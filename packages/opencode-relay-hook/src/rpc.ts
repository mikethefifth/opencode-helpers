import { Rpc } from "@opencode/plugin/rpc"

export const WatchPush = Rpc.define({
  id: "watch-push",
  methods: {
    setEnabled: {
      input: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { enabled: { type: "boolean" } },
        required: ["enabled"],
        additionalProperties: false,
      },
    },
    getStatus: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          hasToken: { type: "boolean" },
          /// Epoch ms when the quiet window ends, or null when pushes flow.
          quietUntil: { type: ["number", "null"] },
        },
        required: ["enabled", "hasToken", "quietUntil"],
        additionalProperties: false,
      },
    },
    /// The Watch announces that it is awake. `opening` means the app was just
    /// opened, which also ends any quiet window.
    seen: {
      input: {
        type: "object",
        properties: { opening: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          at: { type: "number" },
          quietUntil: { type: ["number", "null"] },
        },
        required: ["at", "quietUntil"],
        additionalProperties: false,
      },
    },
    setToken: {
      input: {
        type: "object",
        properties: { token: { type: "string" } },
        required: ["token"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { saved: { type: "boolean" } },
        required: ["saved"],
        additionalProperties: false,
      },
      errors: {
        invalid: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
        failed: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    clearToken: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { cleared: { type: "boolean" } },
        required: ["cleared"],
        additionalProperties: false,
      },
      errors: {
        failed: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    test: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { sent: { type: "boolean" } },
        required: ["sent"],
        additionalProperties: false,
      },
      errors: {
        unavailable: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
        failed: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {},
} as const)
