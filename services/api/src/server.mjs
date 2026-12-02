import { createServer } from "node:http";
import { config } from "./config/env.mjs";
import { applyCorsHeaders } from "./middleware/cors.mjs";
import { handleError } from "./middleware/error-handler.mjs";
import { attachRequestLogger } from "./middleware/request-logger.mjs";
import { routeRequest } from "./routes/index.mjs";
import { createPendingMediaUploadMaintenance } from "./services/media-upload-maintenance-service.mjs";
import { resumePendingImageVariants } from "./services/image-variant-service.mjs";
import { startParentPhoneVerificationCleanup } from "./services/parent-phone-verification-service.mjs";
import { logger } from "./utils/logger.mjs";

const mediaUploadMaintenance = createPendingMediaUploadMaintenance();
let imageVariantTimer = null;
const stopPhoneVerificationCleanup = startParentPhoneVerificationCleanup();

const server = createServer(async (request, response) => {
  attachRequestLogger(request, response);
  applyCorsHeaders(request, response, config);

  try {
    await routeRequest(request, response, { config });
  } catch (error) {
    handleError(error, response);
  }
});

server.listen(config.server.port, config.server.host, () => {
  logger.info(`starlitsky-api listening at http://${config.server.host}:${config.server.port}`);
  mediaUploadMaintenance.start();
  void resumePendingImageVariants().catch((error) => logger.error("Image variant startup scan failed", error));
  imageVariantTimer = setInterval(() => {
    void resumePendingImageVariants().catch((error) => logger.error("Image variant pending scan failed", error));
  }, 60_000);
  imageVariantTimer.unref?.();
});

server.on("close", () => {
  mediaUploadMaintenance.stop();
  if (imageVariantTimer) clearInterval(imageVariantTimer);
  stopPhoneVerificationCleanup();
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", reason);
});

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception", error);
});
