"""Runs a command in a pseudo-terminal for the TUI end-to-end tests.

usage: term-runner.py ROWS COLS CMD...
stdin lines:  W <base64>  write to the terminal | R <rows> <cols>  resize | C  close the terminal (hang up)
stdout lines: O <base64>  terminal output       | E <code>  the command ended (negative = signal)
"""
import base64, fcntl, os, pty, select, struct, sys, termios

rows, cols = int(sys.argv[1]), int(sys.argv[2])
pid, master = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    # Ink prints only the last frame when CI is set, and a real operator terminal never has it
    os.environ.pop("CI", None)
    os.execvp(sys.argv[3], sys.argv[3:])


def size(r, c):
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))


size(rows, cols)
out = sys.stdout
pending = b""
stdin_open = True
while True:
    fds = [master] + ([0] if stdin_open else [])
    ready, _, _ = select.select(fds, [], [], 0.1)
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b""
        if data:
            out.write("O " + base64.b64encode(data).decode() + "\n")
            out.flush()
        else:
            break
    if 0 in ready:
        chunk = os.read(0, 65536)
        if not chunk:
            stdin_open = False
        pending += chunk
        while b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            kind, _, arg = line.decode().partition(" ")
            if kind == "W":
                os.write(master, base64.b64decode(arg))
            elif kind == "R":
                r, c = arg.split()
                size(int(r), int(c))
            elif kind == "C":
                os.close(master)
                master = -1
                break
    if master == -1:
        break
try:
    _, status = os.waitpid(pid, 0)
except ChildProcessError:
    status = 0
code = os.waitstatus_to_exitcode(status)
out.write("E %d\n" % code)
out.flush()
