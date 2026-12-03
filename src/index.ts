import { Hono } from "hono";
import { createApp } from "./app.js";

// Vercel's Hono detector looks for a direct `hono` import in the entrypoint.
const root = new Hono();
root.route("/", createApp());

export default root;
