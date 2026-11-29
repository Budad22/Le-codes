"""Fine-tune a LoRA adapter on a local checkpoint."""
import argparse
import json
from pathlib import Path
from shutil import copyfile
import sys

import torch
from peft import LoraConfig, PeftModel, get_peft_model
from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainingArguments, set_seed


class AnswerOnlyTrainer(Trainer):
    """Avoid projecting prompt tokens into the full vocabulary during training."""

    def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
        # This trainer uses a batch size of one. Logit i predicts token i+1.
        labels = inputs["labels"][0, 1:]
        positions = torch.nonzero(labels.ne(-100), as_tuple=True)[0]
        outputs = model(input_ids=inputs["input_ids"], attention_mask=inputs.get("attention_mask"),
                        logits_to_keep=positions)
        loss = torch.nn.functional.cross_entropy(outputs.logits[0].float(), labels[positions])
        return (loss, outputs) if return_outputs else loss


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, default=Path("../qwen3-training-base"))
    parser.add_argument("--initial-adapter", type=Path)
    parser.add_argument("--no-thinking", action="store_true")
    parser.add_argument("--skip-long-examples", action="store_true")
    parser.add_argument("--answer-only-logits", action="store_true")
    parser.add_argument("--host-embedding", action="store_true")
    parser.add_argument("--device", choices=("cuda", "cpu"), default="cuda")
    parser.add_argument("--last-layers", type=int)
    parser.add_argument("--eval-interval", type=int, default=35)
    parser.add_argument("--validation-limit", type=int)
    parser.add_argument("--steps", type=int, default=140)
    parser.add_argument("--context", type=int, default=512)
    parser.add_argument("--accumulation", type=int, default=4)
    parser.add_argument("--learning-rate", type=float, default=0.00008)
    options = parser.parse_args()
    cpu = options.device == "cpu"
    if cpu and options.host_embedding:
        parser.error("--host-embedding requires CUDA")
    if options.last_layers is not None and options.last_layers < 1:
        parser.error("--last-layers must be positive")
    if cpu:
        torch.set_num_threads(2)
        torch.set_num_interop_threads(1)
    elif not torch.cuda.is_available():
        raise RuntimeError("CUDA training required")
    base = options.base.resolve()
    set_seed(384)
    tokenizer = AutoTokenizer.from_pretrained(base)

    def dataset(split):
        result = []
        skipped = 0
        for line in Path(f"selector-{split}.jsonl").read_text(encoding="utf-8").splitlines():
            item = json.loads(line)
            template = {"enable_thinking": False} if options.no_thinking else {}
            prompt = tokenizer.apply_chat_template(item["messages"], tokenize=True, add_generation_prompt=True,
                                                   return_dict=False, **template)
            answer = tokenizer.encode(item["answer"],add_special_tokens=False)+[tokenizer.eos_token_id]
            if len(prompt) + len(answer) > options.context:
                if options.skip_long_examples:
                    skipped += 1
                    continue
                raise ValueError("Example exceeds training context")
            result.append({"input_ids":prompt+answer,"labels":[-100]*len(prompt)+answer})
        if not result:
            raise ValueError(f"No usable examples in {split}")
        print(f"{split}: {len(result)} examples, {skipped} over {options.context} tokens", flush=True)
        return result

    train, validation = dataset("train"), dataset("validation")
    if options.validation_limit:
        validation = validation[:options.validation_limit]
    if options.host_embedding:
        sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "engine/remote"))
        from qwen_model import load_qwen
        model = load_qwen(base, host_embedding=True)
    elif cpu:
        model = AutoModelForCausalLM.from_pretrained(base, dtype=torch.float32)
    else:
        model = AutoModelForCausalLM.from_pretrained(base, device_map={"": 0}, dtype=torch.float16)
    model.config.use_cache = False
    model.requires_grad_(False)
    if options.initial_adapter:
        adapter_options = {"torch_device": "cpu"} if cpu else {}
        model = PeftModel.from_pretrained(model, str(options.initial_adapter), is_trainable=True, **adapter_options)
    else:
        layers = {}
        if options.last_layers is not None:
            total = model.config.num_hidden_layers
            layers = {"layers_to_transform": list(range(max(0, total - options.last_layers), total)),
                      "layers_pattern": "layers"}
        model = get_peft_model(model, LoraConfig(r=8, lora_alpha=16, target_modules=["q_proj", "v_proj"],
                                                 lora_dropout=0.05, task_type="CAUSAL_LM", **layers))
    model.print_trainable_parameters()

    interval = min(options.eval_interval, options.steps)
    args = TrainingArguments(output_dir="selector-checkpoints",per_device_train_batch_size=1,
        per_device_eval_batch_size=1,gradient_accumulation_steps=options.accumulation,max_steps=options.steps,
        learning_rate=options.learning_rate,warmup_steps=8,lr_scheduler_type="cosine",logging_steps=5,
        logging_first_step=True,
        eval_strategy="steps",eval_steps=interval,save_strategy="steps",save_steps=interval,save_total_limit=2,
        load_best_model_at_end=True,metric_for_best_model="eval_loss",greater_is_better=False,
        gradient_checkpointing=not cpu,gradient_checkpointing_kwargs={"use_reentrant":False}, label_names=["labels"],
        use_cpu=cpu,fp16=not cpu,report_to="none",dataloader_pin_memory=False,disable_tqdm=True,seed=384)
    trainer_type = AnswerOnlyTrainer if options.answer_only_logits else Trainer
    trainer = trainer_type(model=model,args=args,train_dataset=train,eval_dataset=validation)
    if options.answer_only_logits:
        trainer.model_accepts_loss_kwargs = False
    trainer.train()
    output = Path("selector-adapter")
    checkpoint = trainer.state.best_model_checkpoint
    if checkpoint is None:
        model.save_pretrained(output)
    else:
        output.mkdir(exist_ok=True)
        for name in ("adapter_config.json", "adapter_model.safetensors"):
            copyfile(Path(checkpoint) / name, output / name)


if __name__=="__main__":
    main()
