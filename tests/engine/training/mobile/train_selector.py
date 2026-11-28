"""Fine-tune a small LoRA adapter on an already downloaded 4-bit checkpoint."""
import argparse
import json
from pathlib import Path

import torch
from peft import LoraConfig, PeftModel, get_peft_model
from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainingArguments, set_seed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--initial-adapter", type=Path)
    parser.add_argument("--steps", type=int, default=140)
    parser.add_argument("--learning-rate", type=float, default=0.00008)
    options = parser.parse_args()
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA training required")
    base = Path("../qwen3-training-base")
    set_seed(384)
    tokenizer = AutoTokenizer.from_pretrained(base)
    model = AutoModelForCausalLM.from_pretrained(base, device_map={"":0}, dtype=torch.float16)
    model.config.use_cache = False
    model.requires_grad_(False)
    if options.initial_adapter:
        model = PeftModel.from_pretrained(model, str(options.initial_adapter), is_trainable=True)
    else:
        model = get_peft_model(model,LoraConfig(r=8,lora_alpha=16,target_modules=["q_proj","v_proj"],
                                            lora_dropout=0.05,task_type="CAUSAL_LM"))
    model.print_trainable_parameters()

    def dataset(split):
        result = []
        for line in Path(f"selector-{split}.jsonl").read_text(encoding="utf-8").splitlines():
            item = json.loads(line)
            prompt = tokenizer.apply_chat_template(item["messages"],tokenize=True,add_generation_prompt=True)
            answer = tokenizer.encode(item["answer"],add_special_tokens=False)+[tokenizer.eos_token_id]
            if len(prompt)+len(answer)>512:
                raise ValueError("Example exceeds training context")
            result.append({"input_ids":prompt+answer,"labels":[-100]*len(prompt)+answer})
        return result

    args = TrainingArguments(output_dir="selector-checkpoints",per_device_train_batch_size=1,
        per_device_eval_batch_size=1,gradient_accumulation_steps=4,max_steps=options.steps,
        learning_rate=options.learning_rate,warmup_steps=8,lr_scheduler_type="cosine",logging_steps=5,
        eval_strategy="steps",eval_steps=35,save_strategy="steps",save_steps=35,save_total_limit=2,
        load_best_model_at_end=True,metric_for_best_model="eval_loss",greater_is_better=False,
        gradient_checkpointing=True,gradient_checkpointing_kwargs={"use_reentrant":False},
        fp16=True,report_to="none",dataloader_pin_memory=False,disable_tqdm=True,seed=384)
    trainer = Trainer(model=model,args=args,train_dataset=dataset("train"),eval_dataset=dataset("validation"))
    trainer.train()
    model.save_pretrained("selector-adapter")


if __name__=="__main__":
    main()
