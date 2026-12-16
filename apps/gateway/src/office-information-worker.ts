import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type {
  OfficePublicInformation,
  OfficePublicRequest,
} from '@rax-digital/application';

const executable = fileURLToPath(
  new URL('../../office-information/dist/lookup-worker.js', import.meta.url),
);
const maxWorkers = 4;

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function bounded(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max ? value : '';
}

function website(raw: unknown) {
  const url = URL.parse(bounded(raw, 2_048));
  return url?.protocol === 'https:' && !url.username && !url.password
    ? url
    : undefined;
}

function executeLookup(
  request: OfficePublicRequest,
  signal: AbortSignal,
  searchKey: string | undefined,
): Promise<unknown> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [executable],
      {
        // In particular: no provider keys, database URL, or inherited Node flags.
        env:
          request.name === 'web_search' && searchKey !== undefined
            ? { RCG_OFFICE_PUBLIC_SEARCH_KEY: searchKey }
            : {},
        encoding: 'utf8',
        maxBuffer: 8_192,
        timeout: 6_000,
        signal,
      },
      (error, stdout) => {
        if (error) {
          resolve(undefined);
          return;
        }
        try {
          resolve(JSON.parse(stdout) as unknown);
        } catch {
          resolve(undefined);
        }
      },
    );
    child.stdin?.on('error', () => {
      /* Child exit is handled by execFile. */
    });
    child.stdin?.end(JSON.stringify(request));
  });
}

type Execute = typeof executeLookup;

/** Office control-plane boundary. The allowlisted first-party child process
 * performs the network lookup; it isn't a general or compute sandbox. */
export function createOfficeInformationWorker(
  searchKey?: string,
  run: Execute = executeLookup,
): OfficePublicInformation {
  let active = 0;
  return {
    webSearchEnabled: searchKey !== undefined,
    async lookup(request, language, signal) {
      const failure = {
        status: 'answered' as const,
        text: {
          'zh-hans':
            '现在没能核实这条实时信息。我不会用旧资料或猜测替代，请稍后再试。',
          ja: '最新情報を確認できませんでした。推測や古い情報で代用せず、時間をおいてお試しください。',
          en: 'I could not verify live information. I have not substituted a guess or stale data; please try again later.',
        }[language],
      };
      if (
        active >= maxWorkers ||
        signal.aborted ||
        (request.name === 'web_search' && searchKey === undefined)
      )
        return failure;
      active++;
      try {
        const payload = record(await run(request, signal, searchKey));
        signal.throwIfAborted();
        if (payload.status !== 'ok') return failure;
        if (request.name === 'weather_forecast') {
          const forecast = record(payload.forecast);
          const source = record(forecast.source);
          const url = website(source.url);
          const title = bounded(source.title, 100);
          const area = bounded(forecast.area, 48);
          const date = bounded(forecast.date, 10);
          const issue = bounded(forecast.issuedAt, 25);
          const weather = bounded(forecast.conditions, 320);
          if (
            url?.origin !== 'https://www.jma.go.jp' ||
            url.pathname !== '/bosai/forecast/' ||
            !title ||
            !area ||
            !date ||
            !issue ||
            !weather
          )
            return failure;
          const rain = Array.isArray(forecast.rain)
            ? (forecast.rain as unknown[]).slice(0, 4).flatMap((row) => {
                const { startsAt, percent } = record(row);
                return typeof startsAt === 'string' &&
                  startsAt.startsWith(date + 'T') &&
                  typeof percent === 'number' &&
                  Number.isInteger(percent) &&
                  percent >= 0 &&
                  percent <= 100
                  ? [startsAt.slice(11, 16) + ' — ' + String(percent) + '%']
                  : [];
              })
            : [];
          const copy = {
            'zh-hans': [
              '官方天气预报',
              '预报原文（日语）',
              '各时段降水概率',
              '气象厅发布时间',
            ],
            ja: [
              '公式の天気予報',
              '予報',
              '時間帯別の降水確率',
              '気象庁の発表時刻',
            ],
            en: [
              'Official forecast',
              'Forecast (Japanese original)',
              'Rain probability by period',
              'JMA issue time',
            ],
          }[language];
          const details = [
            area + ' · ' + date + '（JST）' + '\n' + (copy[0] ?? ''),
            (copy[1] ?? '') + '：' + weather,
            ...(rain.length === 0
              ? []
              : [(copy[2] ?? '') + '：' + rain.join(' / ')]),
            (copy[3] ?? '') +
              '：' +
              issue.slice(0, 16).replace('T', ' ') +
              ' JST',
          ].join('\n');
          return {
            status: 'answered',
            text: details,
            sources: [{ title, url: url.href }],
          };
        }
        const hits = Array.isArray(payload.hits)
          ? (payload.hits as unknown[]).slice(0, 4).flatMap((value) => {
              const item = record(value);
              const url = website(item.url);
              const title = bounded(item.title, 280);
              const snippet = bounded(item.snippet, 600);
              return url && title && snippet
                ? [{ url: url.href, title, snippet }]
                : [];
            })
          : [];
        if (hits.length === 0) return failure;
        const heading = {
          'zh-hans': '以下是公开网页的搜索摘要，请打开出处核对原文。',
          ja: '公開ウェブの検索結果です。出典から原文を確認できます。',
          en: 'Public web search results. Open the sources to check the original text.',
        }[language];
        return {
          status: 'answered',
          text:
            heading +
            '\n\n' +
            hits
              .map(
                (hit, i) =>
                  String(i + 1) + '. ' + hit.title + '\n' + hit.snippet,
              )
              .join('\n\n'),
          sources: hits.map(({ title, url }) => ({ title, url })),
        };
      } catch {
        return failure;
      } finally {
        active--;
      }
    },
  };
}
