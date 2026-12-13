# 在模拟终端里把命令行走一遍（假模型）：输入需求、方向键选流程、开始、逐张卡选第一项。
# python3 test/cli-pty.py <目录：里面有 home/、repo/、fake.json>
import os, pty, re, select, sys, time

S = sys.argv[1]
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
env = dict(os.environ, GAVEL_HOME=S + '/home', GAVEL_FAKE_AGENTS=S + '/fake.json')
pid, fd = pty.fork()
if pid == 0:
    os.chdir(S + '/repo')
    os.execvpe(root + '/bin/gavel', ['gavel'], env)
out = b''

def read(t=1.5):
    global out
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            try:
                d = os.read(fd, 65536)
            except OSError:
                return False
            if not d:
                return False
            out += d
    return True

def send(s, t=1.5):
    os.write(fd, s.encode())
    return read(t)

read(2)
send('把问候语改成你好\r')                      # 需求
send('\x1b[B\x1b[B\x1b[B', 0.5); send('\r')    # 流程：往下三格，选「小改动」
send('\r', 3)                                  # 模型：开始
alive = True
for _ in range(12):
    if not alive:
        break
    alive = send('\r', 2.5)                    # 每张卡都选第一项
txt = re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', out.decode('utf8', 'replace')).replace('\r', '\n')
lines = []
for l in txt.split('\n'):
    # 状态行原地刷新会留下很多相似的行，相邻的只留一条
    if l.strip() and (not lines or lines[-1][:16] != l[:16]):
        lines.append(l)
print('\n'.join(lines))
ok = '完成。' in txt and '待确认：复核结论' in txt and '❯ 小改动' in txt
print('\ncli-pty', 'OK' if ok else 'FAILED')
sys.exit(0 if ok else 1)
