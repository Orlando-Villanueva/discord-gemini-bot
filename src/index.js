import "dotenv/config";
import { loadConfig } from "./config.js";
import { createInteractionServer } from "./server.js";

try {
  const config = loadConfig();
  const server = createInteractionServer(config);

  server.on("error", (error) => {
    console.error(`Could not start Discord AI Bot: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(config.port, () => {
    console.log(`Discord AI Bot listening on port ${config.port} with ${config.openai.model}.`);
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
