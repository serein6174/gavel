// 脚本拍板台：按预先写好的答案回答每张决策卡，并把看到的卡片记下来。
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import type { Answer, DecisionCard, Desk, NoticeLevel } from '../../src/desk.ts';

export interface ScriptedAnswer {
  // 卡片标题必须包含这段文字，否则说明流程走偏了
  title: string;
  answer: Answer;
  // 所选动作是「编辑」时，把这段内容写进被编辑的文件
  write?: string;
}

export interface SeenCard {
  stage: string;
  title: string;
  actions: string[];
  artifacts: { kind: string; label: string }[];
  layout?: string;
  backTo?: string[];
  issues?: string[];
}

export class ScriptedDesk implements Desk {
  cards: SeenCard[] = [];
  notices: { level: NoticeLevel; text: string }[] = [];
  private chat: (string | null)[];
  private answers: ScriptedAnswer[];

  constructor(script: { chat?: (string | null)[]; answers: ScriptedAnswer[] }) {
    this.chat = [...(script.chat ?? [])];
    this.answers = [...script.answers];
  }

  // 脚本是否已经全部用完
  get exhausted() {
    return this.answers.length === 0;
  }

  enterStage() {}
  chatReply() {}
  progress() {}

  async chatInput(): Promise<string | null> {
    assert.ok(this.chat.length > 0, '对话脚本用完了，流程却还在等用户输入');
    return this.chat.shift()!;
  }

  notice(_s: unknown, level: NoticeLevel, text: string) {
    this.notices.push({ level, text });
  }

  async decide(_s: unknown, card: DecisionCard): Promise<Answer> {
    this.cards.push({
      stage: card.stage,
      title: card.title,
      actions: card.actions.map((a) => a.label),
      artifacts: card.artifacts.map((a) => ({ kind: a.kind, label: a.label })),
      layout: card.layout,
      backTo: card.backTo,
      issues: card.issues,
    });
    const next = this.answers.shift();
    assert.ok(next, `答案脚本用完了，却又出现一张卡：${card.title}`);
    assert.ok(card.title.includes(next.title), `期望卡片「${next.title}」，实际是「${card.title}」`);
    const act = card.actions.find((a) => a.key === next.answer.key);
    assert.ok(act, `卡片「${card.title}」上没有动作 ${next.answer.key}`);
    if (next.write !== undefined) await writeFile(act.editPath!, next.write);
    return next.answer;
  }
}
