require("node:http").createServer((_, response) => response.end("pnpm-ornek")).listen(process.env.PORT, "0.0.0.0");
