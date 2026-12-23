/**
 * OpenAPI 3.1.0 specification for the StellarStar Developer API v1.
 * Stable, versioned schema with sandbox examples and accounting integration mappings.
 */

export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "StellarStar Developer API",
    version: "1.0.0",
    description:
      "Versioned API and Webhook platform for trusted accounting integrations, event organizers, and expense sync.",
    contact: {
      name: "StellarStar Platform Engineering",
      url: "https://stellarstar.app/developer",
    },
    license: {
      name: "MIT",
    },
  },
  servers: [
    {
      url: "/api/v1",
      description: "Current environment API v1 endpoint",
    },
  ],
  security: [
    {
      BearerAuth: [],
    },
  ],
  paths: {
    "/trips": {
      get: {
        summary: "List permitted trips",
        description:
          "Returns paginated trips where the authenticated wallet is either the creator or a member.",
        operationId: "listTrips",
        parameters: [
          {
            name: "limit",
            in: "query",
            description: "Number of records to return (1-100)",
            schema: { type: "integer", default: 20, minimum: 1, maximum: 100 },
          },
          {
            name: "cursor",
            in: "query",
            description: "Opaque keyset cursor: the nextCursor returned by the previous page",
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Successful response",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/TripListResponse",
                },
              },
            },
          },
          "401": { $ref: "#/components/responses/UnauthorizedError" },
          "403": { $ref: "#/components/responses/ForbiddenError" },
          "429": { $ref: "#/components/responses/RateLimitError" },
        },
      },
      post: {
        summary: "Create a new trip",
        description:
          "Creates a new trip draft. Requires an `Idempotency-Key` header; a retry with the same key replays the original response.",
        operationId: "createTrip",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/CreateTripRequest",
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Trip created successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/TripResponse",
                },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequestError" },
          "401": { $ref: "#/components/responses/UnauthorizedError" },
          "403": { $ref: "#/components/responses/ForbiddenError" },
          "409": { $ref: "#/components/responses/IdempotencyConflictError" },
        },
      },
    },
    "/trips/{id}": {
      get: {
        summary: "Get trip details",
        description: "Returns details of a trip if user is authorized.",
        operationId: "getTripById",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": {
            description: "Trip details",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/TripResponse" },
              },
            },
          },
          "404": { $ref: "#/components/responses/NotFoundError" },
        },
      },
    },
    "/expenses": {
      get: {
        summary: "List expenses",
        description: "Returns paginated expenses for permitted trips.",
        operationId: "listExpenses",
        parameters: [
          {
            name: "trip_id",
            in: "query",
            description: "Filter expenses by trip ID",
            schema: { type: "string" },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", default: 20 },
          },
          {
            name: "cursor",
            in: "query",
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Paginated expense list",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExpenseListResponse" },
              },
            },
          },
        },
      },
      post: {
        summary: "Create an expense",
        description:
          "Adds an expense to a trip. Requires an `Idempotency-Key` header; a retry with the same key replays the original response.",
        operationId: "createExpense",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/CreateExpenseRequest" },
            },
          },
        },
        responses: {
          "201": {
            description: "Expense created",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExpenseResponse" },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequestError" },
          "409": { $ref: "#/components/responses/IdempotencyConflictError" },
        },
      },
    },
    "/settlements": {
      get: {
        summary: "Query settlements",
        description: "Lists settlement transactions, proofs, and status.",
        operationId: "listSettlements",
        parameters: [
          {
            name: "trip_id",
            in: "query",
            schema: { type: "string" },
          },
          {
            name: "expense_id",
            in: "query",
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Settlements list",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SettlementListResponse" },
              },
            },
          },
        },
      },
    },
    "/webhooks": {
      get: {
        summary: "List registered webhooks",
        description: "Returns webhooks configured by the authenticated wallet.",
        operationId: "listWebhooks",
        responses: {
          "200": {
            description: "Webhooks list",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/WebhookListResponse" },
              },
            },
          },
        },
      },
      post: {
        summary: "Register a webhook endpoint",
        description:
          "Registers a new webhook URL. Returns the secret key for HMAC-SHA256 signature verification. Requires an `Idempotency-Key` header.",
        operationId: "registerWebhook",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/RegisterWebhookRequest" },
            },
          },
        },
        responses: {
          "201": {
            description: "Webhook registered",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/WebhookEndpointResponse" },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequestError" },
          "409": { $ref: "#/components/responses/IdempotencyConflictError" },
        },
      },
    },
    "/webhooks/{id}": {
      delete: {
        summary: "Delete a webhook endpoint",
        operationId: "deleteWebhook",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        responses: {
          "200": { description: "Webhook deleted successfully" },
          "400": { $ref: "#/components/responses/BadRequestError" },
          "404": { $ref: "#/components/responses/NotFoundError" },
          "409": { $ref: "#/components/responses/IdempotencyConflictError" },
        },
      },
    },
    "/webhooks/test": {
      post: {
        summary: "Dispatch test webhook ping",
        description:
          "Triggers a mock `ping` event to the specified webhook endpoint to verify connectivity. Requires an `Idempotency-Key` header.",
        operationId: "testWebhook",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  webhook_id: { type: "string" },
                },
                required: ["webhook_id"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Test delivery result",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/WebhookDeliveryLog" },
              },
            },
          },
          "400": { $ref: "#/components/responses/BadRequestError" },
          "409": { $ref: "#/components/responses/IdempotencyConflictError" },
        },
      },
    },
    "/webhooks/deliveries": {
      get: {
        summary: "List webhook delivery logs",
        description: "Returns recent delivery attempts, status codes, and latency.",
        operationId: "listDeliveries",
        responses: {
          "200": {
            description: "Delivery logs list",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/DeliveryLogsResponse" },
              },
            },
          },
        },
      },
    },
    "/tokens": {
      get: {
        summary: "List scoped API tokens",
        operationId: "listTokens",
        security: [{ WalletSession: [] }],
        responses: { "200": { description: "Token list" }, "401": { $ref: "#/components/responses/UnauthorizedError" } },
      },
      post: {
        summary: "Create a scoped API token",
        operationId: "createToken",
        security: [{ WalletSession: [] }],
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { name: { type: "string", maxLength: 120 }, scopes: { type: "array", maxItems: 6, items: { type: "string" } }, expires_in_days: { type: "integer", minimum: 1, maximum: 365 } } } } } },
        responses: { "201": { description: "Token created; full token shown once" }, "400": { $ref: "#/components/responses/BadRequestError" }, "401": { $ref: "#/components/responses/UnauthorizedError" } },
      },
    },
    "/tokens/{id}": {
      delete: {
        summary: "Revoke an API token",
        operationId: "revokeToken",
        security: [{ WalletSession: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        responses: { "200": { description: "Token revoked" }, "401": { $ref: "#/components/responses/UnauthorizedError" }, "404": { $ref: "#/components/responses/NotFoundError" } },
      },
    },
    "/audit-logs": {
      get: {
        summary: "List API audit logs",
        operationId: "listAuditLogs",
        parameters: [{ name: "limit", in: "query", schema: { type: "integer", default: 50, minimum: 1, maximum: 100 } }],
        responses: { "200": { description: "Audit log entries" }, "401": { $ref: "#/components/responses/UnauthorizedError" }, "429": { $ref: "#/components/responses/RateLimitError" } },
      },
    },
  },
  components: {
    securitySchemes: {
      WalletSession: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      BearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "stk_live_*",
        description:
          "Scoped API token issued via the Developer Platform console or `/api/v1/tokens`.",
      },
    },
    parameters: {
      IdempotencyKey: {
        name: "Idempotency-Key",
        in: "header",
        required: true,
        description:
          "Required on every write. 8–255 visible ASCII characters; a UUID is recommended. " +
          "Reuse the same key when retrying the same request: a completed 2xx response is " +
          "replayed with `Idempotent-Replayed: true`. A missing or malformed key returns 400 " +
          "(`IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID`) and nothing is executed.",
        schema: { type: "string", minLength: 8, maxLength: 255, pattern: "^[\\x21-\\x7E]+$" },
      },
    },
    schemas: {
      CreateTripRequest: {
        type: "object",
        required: ["name", "members"],
        properties: {
          name: { type: "string", example: "Berlin Hackathon 2026" },
          description: { type: "string", example: "Team travel and booth expenses" },
          starts_on: { type: "string", format: "date", example: "2026-11-01" },
          ends_on: { type: "string", format: "date", example: "2026-11-07" },
          members: {
            type: "array",
            items: {
              type: "object",
              required: ["name"],
              properties: {
                name: { type: "string", example: "Alex" },
                wallet_address: {
                  type: "string",
                  example: "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVW5S",
                },
              },
            },
          },
        },
      },
      TripResponse: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          description: { type: "string" },
          starts_on: { type: "string" },
          ends_on: { type: "string" },
          members: { type: "array", items: { type: "object" } },
          created_by_wallet: { type: "string" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      TripListResponse: {
        type: "object",
        properties: {
          data: { type: "array", items: { $ref: "#/components/schemas/TripResponse" } },
          pagination: {
            type: "object",
            properties: {
              limit: { type: "integer" },
              cursor: { type: "string", nullable: true },
              has_more: { type: "boolean" },
            },
          },
        },
      },
      CreateExpenseRequest: {
        type: "object",
        required: ["trip_id", "title", "total_amount", "currency", "split_mode"],
        properties: {
          trip_id: { type: "string" },
          title: { type: "string", example: "Flight to Berlin" },
          total_amount: { type: "string", example: "450.0000000" },
          currency: { type: "string", example: "EUR" },
          split_mode: { type: "string", enum: ["equal", "custom"] },
        },
      },
      ExpenseResponse: {
        type: "object",
        properties: {
          id: { type: "string" },
          trip_id: { type: "string" },
          title: { type: "string" },
          total_amount: { type: "string" },
          currency: { type: "string" },
          settled: { type: "boolean" },
          created_at: { type: "string", format: "date-time" },
        },
      },
      ExpenseListResponse: {
        type: "object",
        properties: {
          data: { type: "array", items: { $ref: "#/components/schemas/ExpenseResponse" } },
          pagination: { type: "object" },
        },
      },
      SettlementListResponse: {
        type: "object",
        properties: {
          data: { type: "array", items: { type: "object" } },
        },
      },
      RegisterWebhookRequest: {
        type: "object",
        required: ["url", "events"],
        properties: {
          url: { type: "string", format: "uri", maxLength: 2048, example: "https://accounting.example.com/webhooks" },
          events: {
            type: "array",
            maxItems: 8,
            items: {
              type: "string",
              enum: [
                "trip.created",
                "trip.updated",
                "expense.created",
                "expense.updated",
                "settlement.completed",
                "ping",
              ],
            },
          },
          description: { type: "string", maxLength: 256, example: "QuickBooks Live Sync" },
        },
      },
      WebhookEndpointResponse: {
        type: "object",
        properties: {
          id: { type: "string" },
          url: { type: "string" },
          secret: { type: "string", example: "whsec_..." },
          events: { type: "array", items: { type: "string" } },
          active: { type: "boolean" },
          created_at: { type: "string" },
        },
      },
      WebhookListResponse: {
        type: "object",
        properties: {
          data: { type: "array", items: { $ref: "#/components/schemas/WebhookEndpointResponse" } },
        },
      },
      WebhookDeliveryLog: {
        type: "object",
        properties: {
          id: { type: "string" },
          webhook_id: { type: "string" },
          event: { type: "string" },
          status_code: { type: "integer", nullable: true },
          latency_ms: { type: "integer" },
          success: { type: "boolean" },
          error: { type: "string", nullable: true },
          timestamp: { type: "string" },
          signature: { type: "string" },
        },
      },
      DeliveryLogsResponse: {
        type: "object",
        properties: {
          data: { type: "array", items: { $ref: "#/components/schemas/WebhookDeliveryLog" } },
        },
      },
    },
    responses: {
      BadRequestError: {
        description: "Bad Request - Invalid payload or parameters",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                error: {
                  type: "object",
                  properties: {
                    code: { type: "string" },
                    message: { type: "string" },
                    status: { type: "integer" },
                  },
                },
              },
            },
          },
        },
      },
      UnauthorizedError: {
        description: "Unauthorized - Missing or invalid Bearer token",
      },
      ForbiddenError: {
        description: "Forbidden - Token lacks necessary scope",
      },
      NotFoundError: {
        description: "Not Found - Requested resource does not exist",
      },
      RateLimitError: {
        description: "Too Many Requests - Rate limit exceeded",
      },
      IdempotencyConflictError: {
        description:
          "Conflict - The Idempotency-Key was already used with a different payload " +
          "(`IDEMPOTENCY_CONFLICT`), or the original request is still in progress " +
          "(`IDEMPOTENCY_IN_PROGRESS`, with `Retry-After`).",
      },
    },
  },
} as const;

/** Adds a consistent, machine-readable contract declaration to every operation. */
export function getOpenApiDocument() {
  const document: any = JSON.parse(JSON.stringify(OPENAPI_SPEC));
  for (const [route, pathItem] of Object.entries(document.paths) as [string, any][]) {
    for (const method of ["get", "post", "put", "patch", "delete", "options", "head"]) {
      const operation = pathItem[method];
      if (!operation) continue;
      operation.responses ??= {};
      operation.responses["400"] ??= { $ref: "#/components/responses/BadRequestError" };
      operation.responses["401"] ??= { $ref: "#/components/responses/UnauthorizedError" };
      operation.responses["403"] ??= { $ref: "#/components/responses/ForbiddenError" };
      operation.responses["429"] ??= { $ref: "#/components/responses/RateLimitError" };
      const parameters = (operation.parameters ?? []).map((parameter: any) => {
        if (!parameter.$ref) return parameter;
        const name = parameter.$ref.replace(/^#\/components\/parameters\//, "");
        const resolved = document.components.parameters[name];
        if (!resolved) throw new Error(`Unknown parameter reference: ${parameter.$ref}`);
        return resolved;
      });
      const pageLimit = parameters.find((parameter: any) => parameter.name === "limit" && parameter.in === "query");
      const idempotency = parameters.find((parameter: any) => parameter.name.toLowerCase() === "idempotency-key" && parameter.in === "header");
      const tokenManagement = route.startsWith("/tokens");
      const scopes: Record<string, string[]> = {
        "GET /trips": ["trips:read"], "POST /trips": ["trips:write"], "GET /trips/{id}": ["trips:read"],
        "GET /expenses": ["expenses:read"], "POST /expenses": ["expenses:write"], "GET /settlements": ["settlement:read"],
        "GET /webhooks": ["webhooks:manage"], "POST /webhooks": ["webhooks:manage"], "DELETE /webhooks/{id}": ["webhooks:manage"],
        "POST /webhooks/test": ["webhooks:manage"], "GET /webhooks/deliveries": ["webhooks:manage"],
      };
      operation["x-api-contract"] = {
        authentication: tokenManagement
          ? { mode: "verified wallet session" }
          : { scheme: "BearerAuth", requiredScopes: scopes[`${method.toUpperCase()} ${route}`] ?? [] },
        pagination: { supported: Boolean(pageLimit), limitParameter: pageLimit?.name ?? null, cursorParameter: parameters.find((parameter: any) => parameter.name === "cursor")?.name ?? null },
        errors: Object.keys(operation.responses ?? {}).filter((status) => Number(status) >= 400),
        idempotency: idempotency ? { supported: true, header: idempotency.name } : { supported: false, header: null },
        limits: { rateLimit: tokenManagement ? "20 requests per minute per wallet and IP" : "60 requests per minute per token and IP", pageSize: pageLimit?.schema?.maximum ?? null },
      };
    }
  }
  return document;
}

/**
 * Sandbox accounting mappings for developers building ERP/accounting integrations.
 */
export const ACCOUNTING_SANDBOX_MAPPINGS = {
  quickbooks: {
    description: "Map StellarStar expense splits into QuickBooks Journal Entries",
    example: {
      SyncToken: "1",
      DocNumber: "SS-EXP-202610",
      TxnDate: "2026-10-20",
      Line: [
        {
          Description: "Team Travel Expense",
          Amount: 120.0,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Debit",
            AccountRef: { name: "Travel & Entertainment" },
          },
        },
        {
          Description: "Settlement via Stellar Network (XLM)",
          Amount: 120.0,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Credit",
            AccountRef: { name: "Stellar Clearing Account" },
          },
        },
      ],
    },
  },
  xero: {
    description: "Map StellarStar expenses into Xero Bill LineItems",
    example: {
      Type: "ACCPAY",
      Contact: { Name: "Stellar Travel Group" },
      Date: "2026-10-20",
      DueDate: "2026-10-27",
      LineAmountTypes: "Exclusive",
      LineItems: [
        {
          Description: "Team Dinner & Lodging",
          Quantity: 1,
          UnitAmount: 120.0,
          AccountCode: "420",
        },
      ],
    },
  },
};
