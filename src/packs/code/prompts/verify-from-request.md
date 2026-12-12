{{inputs}}

本次改动 = `git diff {{base}} HEAD`。请逐项复核：
- 先把需求拆成一条条可检查的要求，id 用 R1、R2…，逐条检查是否满足
- 额外发现的问题（回归、安全、明显缺陷、超出需求的多余改动），id 用 X1、X2…

status：pass 已满足；issue 有瑕疵但不阻塞；fail 未满足或有缺陷。
有任何 fail 时 verdict 必须为 fail。issues 里写给主笔的可执行修复要求。
