// Load test with k6 (free, runs locally: https://k6.io). Read-only catalogue endpoints only.
//   k6 run -e BASE=https://<your-api> scripts/load/smoke.k6.js
// Keep it small: the upstream is JioSaavn and Vercel's free plan has fair-use limits.

import { check, sleep } from "k6";
import http from "k6/http";

export const options = {
  stages: [
    { duration: "30s", target: 10 },
    { duration: "1m", target: 10 },
    { duration: "15s", target: 0 },
  ],
  thresholds: { http_req_failed: ["rate<0.01"], http_req_duration: ["p(95)<800"] },
};

const BASE = __ENV.BASE;
const paths = ["/health", "/v1/home", "/v1/search?q=anirudh", "/v1/search?q=ilaiyaraaja"];

export default function () {
  const res = http.get(`${BASE}${paths[Math.floor(Math.random() * paths.length)]}`);
  check(res, { "status 200": (r) => r.status === 200 });
  sleep(1);
}
