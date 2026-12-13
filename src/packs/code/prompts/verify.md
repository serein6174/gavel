{{inputs}}

本次改动 = `git diff {{base}} HEAD`。请逐项复核：
- 简报里的每条验收标准（AC1…）
- 定稿方案的每个步骤（S1…）
- 额外发现的问题（回归、安全、明显缺陷），id 用 X1、X2…

status：pass 已满足；issue 有瑕疵但不阻塞；manual 以你现有的条件无法验证、需要人来确认（见下面的运行环境）；fail 未满足或有缺陷。
有任何 fail 时 verdict 必须为 fail。issues 里写给主笔的可执行修复要求。manual 的项不算 fail，也不要写进 issues。
