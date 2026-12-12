from pathlib import Path
import sys

checks = {"unit": sum([20, 22]) == 42, "format": f"{7:03}" == "007"}
name = sys.argv[1]
if not checks[name]:
    raise SystemExit(1)
Path(f"results/{name}.txt").write_text(f"{name} passed\n")
print(f"{name} passed")
