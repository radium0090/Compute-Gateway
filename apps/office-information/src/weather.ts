import {
  fetchInformation,
  label,
  list,
  record,
  type InformationFailure,
} from './upstream.js';

const locations = {
  osaka: { office: '270000', area: '270000', label: '大阪府' },
  tokyo: { office: '130000', area: '130010', label: '東京地方' },
} as const;

export type WeatherLocation = keyof typeof locations;
export type WeatherDay = 'today' | 'tomorrow';

export function isWeatherLocation(value: unknown): value is WeatherLocation {
  return typeof value === 'string' && Object.hasOwn(locations, value);
}
export interface Forecast {
  readonly date: string;
  readonly area: string;
  readonly issuedAt: string;
  readonly conditions: string;
  readonly rain: readonly {
    readonly startsAt: string;
    readonly percent: number;
  }[];
  readonly source: { readonly title: string; readonly url: string };
}

const tokyoDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const halfHour = 30 * 60 * 1_000;
const dayMs = 24 * 60 * 60 * 1_000;

function isJapanTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/u.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function seriesFor(document: unknown, areaCode: string) {
  return list(record(document).timeSeries)
    .map(record)
    .flatMap((series) => {
      const matchedArea = list(series.areas)
        .map(record)
        .find((area) => record(area.area).code === areaCode);
      return matchedArea === undefined
        ? []
        : [{ dates: list(series.timeDefines), values: matchedArea }];
    });
}

/** Read the published JMA forecast, not observed weather or a model prediction. */
export async function fetchWeather(
  input: unknown,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  clock: () => Date = () => new Date(),
): Promise<
  { readonly status: 'ok'; readonly forecast: Forecast } | InformationFailure
> {
  const { location, day, ...unknownFields } = record(input);
  if (
    Object.keys(unknownFields).length !== 0 ||
    !isWeatherLocation(location) ||
    (day !== 'today' && day !== 'tomorrow')
  )
    return { status: 'invalid' };
  const place = locations[location];
  const now = clock();
  const date = tokyoDate.format(
    now.getTime() + (day === 'tomorrow' ? dayMs : 0),
  );
  const data = await fetchInformation(
    fetcher,
    new URL(
      '/bosai/forecast/data/forecast/' + place.office + '.json',
      'https://www.jma.go.jp',
    ),
    signal,
  );
  if (data === undefined) return { status: 'unavailable' };
  const shortForecast = list(data.json)[0];
  const issuedAt = record(shortForecast).reportDatetime;
  if (!isJapanTime(issuedAt)) return { status: 'no_data' };
  const age = now.getTime() - Date.parse(issuedAt);
  if (age < -halfHour || age > dayMs) return { status: 'no_data' };
  const series = seriesFor(shortForecast, place.area);
  const days = series.find(({ values }) => Array.isArray(values.weathers));
  const dayIndex =
    days?.dates.findIndex(
      (when) => isJapanTime(when) && when.startsWith(date + 'T'),
    ) ?? -1;
  const conditions = label(list(days?.values.weathers)[dayIndex], 160);
  if (!conditions) return { status: 'no_data' };
  const precipitation = series.find(({ values }) => Array.isArray(values.pops));
  const percentages = list(precipitation?.values.pops);
  const rain = (precipitation?.dates ?? [])
    .flatMap((startsAt, index) => {
      const value = percentages[index];
      return isJapanTime(startsAt) &&
        startsAt.startsWith(date + 'T') &&
        typeof value === 'string' &&
        /^(?:\d{1,2}|100)$/u.test(value)
        ? [{ startsAt, percent: Number(value) }]
        : [];
    })
    .slice(0, 4);
  return {
    status: 'ok',
    forecast: {
      date,
      area: place.label,
      issuedAt,
      conditions,
      rain,
      source: {
        title: '気象庁ホームページ（RAX が日付と項目を抽出）',
        url:
          'https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=' +
          place.office,
      },
    },
  };
}
