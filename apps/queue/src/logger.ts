import pino from "pino";

// QUEUE_LOGS=stdout skips the MongoDB transport, whose worker thread costs
// about 35 MB. Nothing in CourseLit reads the queue_logs collection.
export const logger =
    process.env.QUEUE_LOGS === "stdout"
        ? pino()
        : pino(
              pino.transport({
                  target: "pino-mongodb",
                  options: {
                      uri: process.env.DB_CONNECTION_STRING,
                      collection: "queue_logs",
                  },
              }),
          );
