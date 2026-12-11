import { iconUrl, useIconsReady } from '../icons.ts';

/** Game icon with a letter placeholder when the icon is unknown. */
export function Icon(props: { res?: string; label: string; size?: number }) {
  useIconsReady();
  const size = props.size ?? 22;
  const url = props.res ? iconUrl(props.res) : undefined;
  return url ? (
    <img class="icon" src={url} width={size} height={size} alt="" loading="lazy" />
  ) : (
    <span class="icon icon-ph" style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">
      {props.label.charAt(0)}
    </span>
  );
}
