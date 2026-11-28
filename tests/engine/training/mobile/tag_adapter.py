"""Label the inference task in a converted GGUF LoRA without modifying its tensors."""
import argparse
from pathlib import Path

import gguf
from gguf.scripts.gguf_new_metadata import MetadataDetails, copy_with_new_metadata


def tag(source, destination, task):
    if destination.exists():
        raise FileExistsError(destination)
    reader = gguf.GGUFReader(source)
    arch = reader.get_field(gguf.Keys.General.ARCHITECTURE).contents()
    if reader.get_field("general.type").contents() != "adapter":
        raise ValueError("Expected a GGUF adapter")
    writer = gguf.GGUFWriter(destination, arch=arch, endianess=reader.endianess)
    copy_with_new_metadata(reader, writer, {"adapter.lora.task_name":
                           MetadataDetails(gguf.GGUFValueType.STRING, task)}, [])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("task", choices=["meeting-topic-verifier", "meeting-event-selector"])
    args = parser.parse_args()
    tag(args.source, args.destination, args.task)
