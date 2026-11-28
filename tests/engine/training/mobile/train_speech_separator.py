"""Adapt a pretrained two-speaker Conv-TasNet to conversational overlap on a CUDA server.

Input files 09.npz through 20.npz contain isolated stereo PCM16 (16 kHz).
Calls 19 and 20 are validation only. The original Asteroid tensor names are
retained in the output state for exporting the same network to ONNX.
"""
import argparse
import json
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


class Separator(nn.Module):
    def __init__(self, state):
        super().__init__()
        self.weights = nn.ParameterDict()
        for key, value in state.items():
            if not value.is_floating_point():
                continue
            trainable = key.startswith(("masker.mask_net.", "decoder."))
            if key.startswith("masker.TCN."):
                trainable = int(key.split(".")[2]) >= 16
            self.weights[key.replace(".", "__")] = nn.Parameter(value, requires_grad=trainable)

    def w(self, key):
        return self.weights[key.replace(".", "__")]

    def conv(self, x, prefix, **kwargs):
        return F.conv1d(x, self.w(prefix+".weight"), self.w(prefix+".bias"), **kwargs)

    def norm(self, x, prefix):
        return F.group_norm(x, 1, self.w(prefix+".gamma"), self.w(prefix+".beta"), eps=1e-8)

    def forward(self, mix):
        features = F.conv1d(mix[:, None], self.w("encoder.filterbank._filters"), stride=16)
        x = self.conv(self.norm(features, "masker.bottleneck.0"), "masker.bottleneck.1")
        skip = 0
        for j in range(24):
            prefix = f"masker.TCN.{j}"
            shared = prefix + ".shared_block."
            dilation = 2**(j % 8)
            z = self.conv(x, shared+"0")
            z = self.norm(F.prelu(z, self.w(shared+"1.weight")), shared+"2")
            z = self.conv(z, shared+"3", groups=512, dilation=dilation, padding=dilation)
            z = self.norm(F.prelu(z, self.w(shared+"4.weight")), shared+"5")
            x = x + self.conv(z, prefix+".res_conv")
            skip = skip + self.conv(z, prefix+".skip_conv")
        masks = self.conv(F.prelu(skip, self.w("masker.mask_net.0.weight")), "masker.mask_net.1")
        masks = masks.relu().reshape(len(mix), 2, *features.shape[1:])
        sources = (masks * features[:, None]).flatten(0, 1)
        output = F.conv_transpose1d(sources, self.w("decoder.filterbank._filters"), stride=16)
        output = output.reshape(len(mix), 2, -1)
        # Match the absolute level of this recording. Original training optimizes a scale-invariant loss.
        total = output.sum(1)
        gain = (mix * total).sum(-1) / total.square().sum(-1).clamp_min(1e-10)
        return output * gain[:, None, None]


def crop(call, rng, length, channel=None):
    for _ in range(80):
        start = rng.randint(0, len(call)-length)
        block = call[start:start+length].T.astype(np.float32) / 32768
        if channel is not None:
            block = block[channel]
        if np.mean(block**2) > 1e-5:
            return block
    return block


def example(calls, rng, length=32000):
    call = rng.choice(calls)
    if rng.random() < .65:
        # Independent onset times generate overlaps even in polite conversations.
        sources = np.stack([crop(call, rng, length, j) for j in (0, 1)])
    else:
        sources = crop(call, rng, length)
    for j in (0, 1):
        x = sources[j].copy()
        sources[j] *= rng.uniform(.65, 1.1)
        if rng.random() < .75:
            for _ in range(5):
                delay = rng.randint(36, 1050)
                sources[j, delay:] += x[:-delay] * rng.uniform(-.24, .24) * np.exp(-delay/1000)
    scale = np.sqrt(np.mean(sources.sum(0)**2))
    return sources * (.05 / max(scale,.001))


def loss(model, targets):
    estimate = model(targets.sum(1))
    def errors(reference):
        # A quiet voice still contributes to the objective. The floor also
        # penalizes separation artifacts during single-speaker intervals.
        scale = reference.square().mean(-1).clamp_min(.00005)
        return ((estimate-reference).square().mean(-1)/scale).mean(1)
    return torch.minimum(errors(targets), errors(targets.flip(1))).mean()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("original", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--steps", type=int, default=750)
    args = parser.parse_args()
    if not torch.cuda.is_available():
        raise RuntimeError("Training requires a CUDA server")
    torch.manual_seed(24617)
    train_rng = random.Random(24617)
    names = sorted(args.data.glob("[0-9][0-9].npz"))
    def load(paths):
        return [np.load(f)["pcm"] for f in paths]
    train = load([f for f in names if 9 <= int(f.stem) <= 18])
    valid = load([f for f in names if int(f.stem) in (19, 20)])
    if len(train) < 5 or len(valid) != 2:
        raise ValueError("Need separate training and validation calls")
    checkpoint = torch.load(args.original, map_location="cpu", weights_only=True)["state_dict"]
    model = Separator(checkpoint).cuda()
    optimizer = torch.optim.AdamW((w for w in model.parameters() if w.requires_grad), lr=8e-5)
    def batch(calls, rng):
        return torch.from_numpy(np.stack([example(calls,rng),example(calls,rng)])).cuda()
    def evaluate():
        rng = random.Random(19271)
        with torch.inference_mode():
            return float(np.mean([loss(model,batch(valid,rng)).item() for _ in range(24)]))
    best = evaluate()
    print(json.dumps(dict(step=0, validation=best)), flush=True)
    for step in range(1,args.steps+1):
        optimizer.zero_grad(set_to_none=True)
        value = loss(model,batch(train,train_rng))
        if not torch.isfinite(value):
            raise RuntimeError(f"Non-finite loss at step {step}")
        value.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 3.)
        optimizer.step()
        if step % 50 == 0 or step == args.steps:
            score = evaluate()
            print(json.dumps(dict(step=step, train=value.item(), validation=score)),flush=True)
            if score < best:
                best = score
                output = {k: model.w(k).detach().cpu() if k.replace(".","__") in model.weights else v
                          for k,v in checkpoint.items()}
                tmp = args.output.with_suffix(".tmp")
                torch.save(dict(state_dict=output, step=step, validation=score),tmp)
                tmp.replace(args.output)


if __name__ == "__main__":
    main()
