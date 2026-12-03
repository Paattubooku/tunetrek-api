import { serve } from "@hono/node-server";
import { createApp } from "./app.js";

serve({ fetch: createApp().fetch, port: Number(process.env.PORT ?? 3000) }, (i) => console.log(`http://localhost:${i.port}`));
