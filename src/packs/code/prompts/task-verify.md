{{inputs}}

# 要复核的任务：{{task.id}} {{task.title}}

{{task}}

这条任务的改动 = `git diff {{base}} HEAD`。只复核这一条任务，其他任务由别人负责，不在这次检查范围里。请逐项复核：
- 这条任务的每条验收标准，id 用 A1、A2…（按上面列出的顺序）
- 额外发现的问题（回归、明显缺陷、改了不该由这条任务改的文件），id 用 X1、X2…

status：pass 已满足；issue 有瑕疵但不阻塞；manual 以你现有的条件无法验证、需要人来确认；fail 未满足或有缺陷。
有任何 fail 时 verdict 必须为 fail。issues 里写给这条任务主笔的可执行修复要求。
