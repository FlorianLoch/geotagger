import solid from "@solidjs/vite-plugin"
import tailwind from "@tailwindcss/vite"
import { defineConfig } from "vite"

const loopback = "127.0.0.1"

export default defineConfig({
  plugins: [
    tailwind(),
    solid(),
    {
      name: "geotagger-loopback",
      configResolved(config) {
        if (config.server.host !== loopback || config.preview.host !== loopback) {
          throw new Error(`GPS Recorder - Image Tagger must listen on ${loopback}`)
        }
      },
    },
  ],
  server: {
    host: loopback,
    port: 5173,
    open: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.GEOTAGGER_PORT ?? 4179}`,
        changeOrigin: false,
      },
    },
  },
  preview: { host: loopback },
})
