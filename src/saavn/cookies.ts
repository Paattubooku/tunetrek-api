const enc = encodeURIComponent;

export type CookieGeo = {
  countryCode: string;
  state: string;
  city: string;
  pin: string;
  lat?: string | undefined;
  lon?: string | undefined;
};

/**
 * Build the cookie header JioSaavn expects. `ip` must be the IP JioSaavn sees for THIS server
 * (egress IP), kept exactly as reported (dots for v4, colons for v6). Never swap dots/colons.
 */
export function buildCookie(ip: string, geo: CookieGeo, lang: string): string {
  return (
    `gdpr_acceptance=true; DL=english; L=${enc(lang)}; ` +
    `geo=${enc(ip)}%2C${geo.countryCode}%2C${enc(geo.state)}%2C${enc(geo.city)}%2C${geo.pin}; ` +
    (geo.lat ? `mm_latlong=${geo.lat}%2C${geo.lon}; ` : "")
  );
}

/** Language-only cookie (no geo) for calls that don't need a city. */
export function langCookie(lang: string): string {
  return `gdpr_acceptance=true; DL=english; L=${enc(lang)}`;
}
