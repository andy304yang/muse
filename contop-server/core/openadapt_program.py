"""Build one reviewed revision in the isolated OpenAdapt Python environment."""
import json
import sys
import shutil
from pathlib import Path
from openadapt_flow.ir import Workflow

def build(source, destination):
    workflow = Workflow.load(source / "bundle")
    original = {step.id: step for step in workflow.steps}
    selected = []
    for item in json.loads((source / "state.json").read_text())["steps"]:
        step = original[item["id"]]
        step.intent = item["description"]
        if step.text is not None and item["text"] is not None:
            # A literal TYPE can carry a readback of the demonstrated value.
            # Keep that check, bound to the reviewed input for this revision.
            for condition in step.expect:
                if condition.kind == "text_present" and condition.text == step.text:
                    condition.text = item["text"]
            step.text = item["text"]
        selected.append(step)
    workflow.steps = selected
    shutil.copytree(source / "bundle", destination / "bundle")
    workflow.save(destination / "bundle")

if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))
