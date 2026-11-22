import { Fragment, useEffect, useState } from 'react';
import type { RouteHop } from '@shared/ipc';
import { api, useStore } from '../state/store';
import { shortName } from '../lib/format';

/** Shows the conversion as stations (formats) joined by lines (the plugin doing each hop). */
export function RouteStrip({ from, to }: { from?: string; to?: string }) {
  const formats = useStore((s) => s.caps?.formats);
  const [route, setRoute] = useState<RouteHop[] | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    if (!from || !to) return setRoute(undefined);
    api.route(from, to).then((r) => live && setRoute(r), () => live && setRoute(null));
    return () => {
      live = false;
    };
  }, [from, to]);

  if (!from || !to || route === undefined) return <p className="muted small">Choose an output format to see how it will be converted.</p>;
  if (route === null) return <p className="route-none">No installed converter handles this pair.</p>;

  const colour = (id: string) => `var(--${formats?.find((f) => f.id === id)?.category ?? 'accent'})`;
  const stations = [route[0]!.from, ...route.map((h) => h.to)];
  return (
    <div>
      <div className="route" role="img" aria-label={`Route: ${stations.map(shortName).join(' to ')}`}>
        {stations.map((s, i) => (
          <Fragment key={`${s}-${i}`}>
            {i > 0 && (
              <div className="track" style={{ ['--c' as string]: colour(s) }}>
                <i />
                <small title={route[i - 1]!.pluginName}>{route[i - 1]!.pluginName}</small>
              </div>
            )}
            <div className={`station${i === stations.length - 1 ? ' end' : ''}`} style={{ ['--c' as string]: colour(s) }}>
              <span className="dot" />
              <b>{shortName(s)}</b>
            </div>
          </Fragment>
        ))}
      </div>
      {route.length > 1 && <p className="muted small">{route.length} steps: intermediate files stay in a private temp folder and are deleted afterwards.</p>}
    </div>
  );
}
