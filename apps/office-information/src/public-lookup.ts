import { record, type InformationFailure } from './upstream.js';
import {
  fetchWeather,
  isWeatherLocation,
  type Forecast,
  type WeatherLocation,
} from './weather.js';
import { searchPublicWeb, type SearchHit } from './web-search.js';

export interface LookupOptions {
  readonly signal: AbortSignal;
  readonly fetcher?: typeof fetch;
  readonly clock?: () => Date;
  /** State from the last successful weather tool call in this conversation. */
  readonly priorWeather?: WeatherLocation;
  /**
   * The caller supplies a key only for an authorized public lookup. A key
   * inside model arguments is always ignored/rejected.
   */
  readonly authorizedSearchKey?: string;
}

export type LookupResult =
  | InformationFailure
  | {
      readonly status: 'ok';
      readonly forecast: Forecast;
      readonly areaContext: WeatherLocation;
    }
  | { readonly status: 'ok'; readonly hits: readonly SearchHit[] };

/** Execute one registered read-only capability. Never fall back to another
 * tool or to an unverified answer on failure. */
export async function runPublicLookup(
  call: unknown,
  options: LookupOptions,
): Promise<LookupResult> {
  const { name, args, ...extra } = record(call);
  if (Object.keys(extra).length !== 0) return { status: 'invalid' as const };

  if (name === 'weather_forecast') {
    const { location, day, ...unknownFields } = record(args);
    if (Object.keys(unknownFields).length !== 0)
      return { status: 'invalid' as const };
    // Only a deliberately omitted location may reuse the previous tool
    // location. A model-selected unsupported city cannot become Osaka.
    const selected = location === undefined ? options.priorWeather : location;
    if (!isWeatherLocation(selected)) return { status: 'invalid' as const };
    const answer = await fetchWeather(
      { location: selected, day },
      options.signal,
      options.fetcher,
      options.clock,
    );
    return answer.status === 'ok'
      ? { ...answer, areaContext: selected }
      : answer;
  }
  if (name === 'web_search')
    return searchPublicWeb(args, {
      signal: options.signal,
      ...(options.authorizedSearchKey === undefined
        ? {}
        : { key: options.authorizedSearchKey }),
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    });
  return { status: 'invalid' as const };
}
