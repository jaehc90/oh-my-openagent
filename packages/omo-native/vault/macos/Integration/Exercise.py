"""Run the Native launcher and the encrypted Swift broker as separate children."""
import json
import os
from pathlib import Path
from subprocess import PIPE, Popen
import sys
import signal
from tempfile import TemporaryDirectory

driver = Path(sys.argv[1]).resolve()
launcher = Path(__file__).resolve().parents[3] / "test/vault-routine-launcher.js"


def deadline(*_):
    raise TimeoutError("Isolated broker exercise timed out")


signal.signal(signal.SIGALRM, deadline)


def exercise(runtime):
    signal.alarm(60)
    with TemporaryDirectory() as root:
        home = Path(root)
        artifacts = home / "artifacts"
        artifacts.mkdir(mode=0o700)
        env = dict(HOME=root, PATH=os.environ["PATH"], OMO_RUNTIME=runtime,
                   OMO_CODING_AGENT_DIR=str(home / "agent"))
        broker = Popen([driver], env=env, cwd=root, stdin=PIPE, stdout=PIPE, text=True)
        try:
            item = broker.stdout.readline().strip()
            assert len(item) == 36
            frames = 0

            def cli(*args, expected=0):
                nonlocal frames
                mode = "compiled" if runtime == "bun" else "source"
                child = Popen([runtime, launcher, mode, *args], cwd=root, env=env,
                              stdin=PIPE, stdout=PIPE, stderr=PIPE, text=True)
                try:
                    first = child.stdout.readline()
                    if first.startswith("FRAME "):
                        frames += 1
                        broker.stdin.write(first[6:])
                        broker.stdin.flush()
                        reply = broker.stdout.readline()
                        assert reply
                        child.stdin.write(reply)
                        child.stdin.flush()
                        first = ""
                    child.stdin.close()
                    output, errors = child.stdout.read(), child.stderr.read()
                    child.wait(timeout=12)
                    with (artifacts / "transcript").open("a") as log:
                        log.write(first + output + errors)
                    assert child.returncode == expected, (args[0], child.returncode)
                    return json.loads(first + output)
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait()

            config = cli("example", "--vault")
            config["vault"]["item"] = item
            config["guide"] = '한글 / "quotes" and Unicode 🌎'
            (artifacts / "input.json").write_text(json.dumps(config))
            cli("propose", "artifacts/input.json")
            cli("approve", "1")
            assert cli("run", "first")["status"] == "waiting"
            assert cli("resume", "first", expected=1)["status"] == "denied"
            assert cli("prepare", "after")["status"] == "prepared"
            assert cli("run", "approved")["status"] == "waiting"
            draft = cli("resume", "approved")
            assert draft["status"] == "review" and draft["usage"]["tokens"] == 17
            before = frames
            assert cli("resume", "approved")["status"] == "review" and frames == before
            assert len(cli("inbox")) == 1
            cli("accept", str(draft["id"]), "1", "--verified")
            packet = cli("export", str(draft["id"]))
            assert packet["post"] == "Preview results"
            (artifacts / "export.json").write_text(json.dumps(packet))
            assert cli("run", "after", expected=1)["status"] == "denied"
            assert "pendingCancellations" not in cli("pause")
            assert cli("vault-sync")["pendingCancellations"] == 0
            assert frames == 6
            broker.stdin.close()
            summary = broker.stdout.readline().strip()
            assert broker.wait(timeout=10) == 0 and summary.startswith("PASS ")
            print(runtime, mode_name(runtime), summary)
        finally:
            if broker.poll() is None:
                broker.kill()
                broker.wait()
            signal.alarm(0)


def mode_name(runtime):
    return "compiled entry" if runtime == "bun" else "launcher"


for executable in ("node", "bun"):
    exercise(executable)
