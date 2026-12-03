import { Hono } from "hono";
import { spike } from "./spike.js";

const app = new Hono();
app.get("/health", (c) => c.json({ ok: true, region: process.env.VERCEL_REGION ?? "local" }));
app.get("/spike", async (c) => c.json(await spike(Number(c.req.query("n") ?? 1))));
export default app;
