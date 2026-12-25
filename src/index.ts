// Vercel entrypoint: the default export serves every route.

import type { Elysia } from "elysia";
import { createApp } from "./app";

const app: Pick<Elysia, "fetch"> = createApp();

export default app;
