"""Package the reviewed file as a CloudFormation inline function."""

from pathlib import Path
from textwrap import indent

root = Path(__file__).parent
template = (root / "template.yml").read_text()
marker = "          # INCLUDE_HANDLER"
if template.count(marker) != 1:
    raise RuntimeError("Expected one handler placeholder")
print(template.replace(marker, indent((root / "handler.py").read_text(), " " * 10)))
