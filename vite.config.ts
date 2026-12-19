import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { mockApi } from "./dev/mock-api.ts";

export default defineConfig({
  plugins: [react(), mockApi()],
  build: { target: "es2022" },
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts", "dev/**/*.test.ts"],
    environment: "node",
  },
});
