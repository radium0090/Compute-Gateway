import type { OfficePilot, OfficeRun } from './office-pilot.js';

export interface OfficeLeaderReply {
  readonly language: 'ja' | 'zh';
  readonly text: string;
  readonly run?: OfficeRun;
}

/** Both channels address the same workspace. Only synthetic fixture intent is retained. */
export class OfficeLeader {
  public constructor(
    private readonly pilot: OfficePilot,
    private readonly waitForDraftMs?: number,
  ) {}

  public async message(
    operationId: string,
    message: string,
    taskId?: string,
  ): Promise<OfficeLeaderReply> {
    const text = message.normalize('NFKC').trim();
    const language = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
      ? 'ja'
      : 'zh';
    const reply = (
      ja: string,
      zh: string,
      run?: OfficeRun,
    ): OfficeLeaderReply => ({
      language,
      text: language === 'ja' ? ja : zh,
      ...(run === undefined ? {} : { run }),
    });

    if (text.length === 0 || text.length > 2_000) {
      return reply(
        'メッセージは2,000文字以内にしてください。',
        '请输入不超过 2,000 字的消息。',
      );
    }

    const concise = /简洁|简短|精简|短一点|短く|簡潔|短め/u.test(text);
    const polite = /客气|礼貌|正式一些|丁寧|丁重|フォーマル/u.test(text);
    const runs = this.pilot.workspace().runs;
    const latest =
      taskId === undefined ? runs[0] : runs.find((run) => run.id === taskId);
    const isFollowUp =
      /再|更|もう少し|直し|修订|修改|重写|改成|書き直|調整/u.test(text);
    const delivery = /納期|交期|交货日期/u.test(text);
    const quote = /見積|报价|報價/u.test(text);
    const statusRequest =
      /状态|进展|进度|做到哪|拿草稿|看草稿|どこまで|進捗|状況|(?:下書き|返信案)を(?:見せ|確認)/u.test(
        text,
      );

    if ((concise || polite) && (isFollowUp || (!delivery && !quote))) {
      const result = this.pilot.revise(
        operationId,
        concise ? 'concise' : 'polite',
        taskId,
      );
      if (result.ok)
        return describe(
          await this.pilot.settled(result.run.id, this.waitForDraftMs),
          true,
        );
      return failure(result.reason);
    }
    if (statusRequest) return describe(latest);

    if (delivery !== quote) {
      const result = this.pilot.start(
        operationId,
        delivery ? 'ja-delivery' : 'zh-quote',
      );
      if (result.ok)
        return describe(
          await this.pilot.settled(result.run.id, this.waitForDraftMs),
        );
      return failure(result.reason);
    }

    return reply(
      '試用中は「納期の返信案を作って」または「見積もりの返信案を作って」と依頼できます。下書きができたら「もう少し丁寧に」と話しかけてください。',
      '试用可直接说「请写一份日文交期询盘回复」或「帮我起草中文报价回复」。草稿完成后，可以说「再礼貌一点」或「短一点」。',
    );

    function failure(
      reason: 'busy' | 'limit' | 'not_found' | 'conflict',
    ): OfficeLeaderReply {
      switch (reason) {
        case 'busy':
          return reply(
            '別の依頼を処理中です。',
            '已有任务在处理中，请稍后再试。',
          );
        case 'limit':
          return reply(
            'この時間枠の試用上限に達しました。',
            '已达到本时段的试用限额。',
          );
        case 'not_found':
          return reply(
            'まだ下書きがありません。先に依頼を送ってください。',
            '还没有草稿，请先交代一项任务。',
          );
        case 'conflict':
          return reply(
            '下書きの状態が変わりました。現在の進捗をご確認ください。',
            '当前草稿状态不支持此操作，请先查看进度。',
          );
      }
    }

    function describe(
      run: OfficeRun | undefined,
      revised = false,
    ): OfficeLeaderReply {
      if (run === undefined) return failure('not_found');
      if (run.status === 'limit_reached') {
        return reply(
          'トライアルの利用上限に達しました。',
          '已达到试用额度。',
          run,
        );
      }
      if ('draft' in run) {
        const lead = revised
          ? reply(
              '同じ依頼の下書きを修正しました（未送信）。',
              '已修改同一任务的草稿（未发送）。',
              run,
            )
          : reply(
              '下書きを確認できます（未送信）。',
              '草稿可查看（未发送）。',
              run,
            );
        return { ...lead, text: `${lead.text}\n\n${run.draft}` };
      }
      if (run.status === 'drafting' || run.status === 'reviewing') {
        return reply(
          '担当者が作業中です。「下書きを見せて」と送るか、Console で進捗を確認できます。',
          '团队正在处理这项任务。可以发「看草稿」或在 Console 查看进度。',
          run,
        );
      }
      return reply(
        '下書きの処理は完了しませんでした。',
        '这项任务没有生成草稿。',
        run,
      );
    }
  }
}
