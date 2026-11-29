"""Run the private transcription API, including Windows CUDA wheel support."""
import os
from pathlib import Path
import sys
import sysconfig

import uvicorn


def configure_cuda_dlls():
    if sys.platform != "win32" or os.environ.get("MEETING_ASR_DEVICE") != "cuda":
        return []
    vendor = Path(sysconfig.get_path("purelib")) / "nvidia"
    directories = [str(path) for path in sorted(vendor.glob("*/bin")) if path.is_dir()]
    if directories:
        os.environ["PATH"] = os.pathsep.join([*directories, os.environ.get("PATH", "")])
    return [os.add_dll_directory(path) for path in directories]


def main():
    handles = configure_cuda_dlls()
    try:
        uvicorn.run("server:app", host="127.0.0.1", port=8765, access_log=False)
    finally:
        for handle in handles:
            handle.close()


if __name__ == "__main__":
    main()
