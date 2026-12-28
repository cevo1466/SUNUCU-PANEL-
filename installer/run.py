#!/usr/bin/env python3
"""Kurulumun giriş noktası; install.sh çağırır (python3 -I installer/run.py …)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True

from studio_installer.cli import main  # noqa: E402

sys.exit(main(sys.argv[1:]))
