import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    // The echo-guard simulations take about 2 s on an idle box; the gates run them beside other suites.
    testTimeout: 20_000,
  },
});
