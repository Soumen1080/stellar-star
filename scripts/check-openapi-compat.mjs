#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { require as requireTs } from "tsx/cjs/api";

const root = path.resolve(import.meta.dirname, "..");
const snapshotPath = path.join(root, "docs/api/openapi-v1.snapshot.json");
const { getOpenApiDocument } = requireTs("../lib/api/openapi.ts", import.meta.url);
const spec = getOpenApiDocument();

if (process.argv.includes("--update")) {
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
  fs.writeFileSync(snapshotPath, `${JSON.stringify(spec, null, 2)}\n`);
  process.stdout.write("Updated the reviewed OpenAPI v1 snapshot.\n");
  process.exit(0);
}

const baseline = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
const methods = new Set(["get", "post", "put", "patch", "delete", "options", "head"]);
const issues = [];
const has = (object, key) => Object.prototype.hasOwnProperty.call(object ?? {}, key);

function resolveSchema(schema, document) {
  if (!schema?.$ref) return schema;
  const parts = schema.$ref.replace(/^#\//, "").split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  return parts.reduce((value, part) => value?.[part], document);
}

function checkSchema(oldValue, nextValue, where) {
  const oldSchema = resolveSchema(oldValue, baseline);
  const nextSchema = resolveSchema(nextValue, spec);
  if (!oldSchema || !nextSchema) return;
  if (oldSchema.type && nextSchema.type !== oldSchema.type) issues.push(`${where}: schema type changed`);
  for (const value of oldSchema.enum ?? []) if (!(nextSchema.enum ?? []).includes(value)) issues.push(`${where}: enum value removed (${value})`);
  for (const field of nextSchema.required ?? []) if (!(oldSchema.required ?? []).includes(field)) issues.push(`${where}: new required field added (${field})`);
  for (const [name, oldProperty] of Object.entries(oldSchema.properties ?? {})) {
    if (!has(nextSchema.properties, name)) issues.push(`${where}: request/response property removed (${name})`);
    else checkSchema(oldProperty, nextSchema.properties[name], `${where}.${name}`);
  }
  if (oldSchema.items) checkSchema(oldSchema.items, nextSchema.items, `${where}[]`);
}

for (const [route, oldPath] of Object.entries(baseline.paths ?? {})) {
  const nextPath = spec.paths?.[route];
  if (!nextPath) { issues.push(`${route}: path removed`); continue; }
  for (const method of methods) {
    const oldOp = oldPath[method];
    if (!oldOp) continue;
    const nextOp = nextPath[method];
    if (!nextOp) { issues.push(`${method.toUpperCase()} ${route}: operation removed`); continue; }
    if (JSON.stringify(oldOp.security ?? baseline.security) !== JSON.stringify(nextOp.security ?? spec.security)) issues.push(`${method.toUpperCase()} ${route}: auth requirements changed`);
    const oldParameters = (oldOp.parameters ?? []).map((p) => resolveSchema(p, baseline));
    const nextParameters = (nextOp.parameters ?? []).map((p) => resolveSchema(p, spec));
    for (const parameter of oldParameters) {
      const replacement = nextParameters.find((candidate) => candidate.name === parameter.name && candidate.in === parameter.in);
      if (!replacement) issues.push(`${method.toUpperCase()} ${route}: parameter removed (${parameter.name})`);
      if (replacement) checkSchema(parameter.schema, replacement.schema, `${method.toUpperCase()} ${route} parameter ${parameter.name}`);
    }
    for (const parameter of nextParameters) {
      const existed = oldParameters.some((candidate) => candidate.name === parameter.name && candidate.in === parameter.in);
      if (!existed && parameter.required) issues.push(`${method.toUpperCase()} ${route}: new required parameter added (${parameter.name})`);
    }
    if (oldOp.requestBody && !nextOp.requestBody) issues.push(`${method.toUpperCase()} ${route}: request body removed`);
    if (oldOp.requestBody?.required && !nextOp.requestBody?.required) issues.push(`${method.toUpperCase()} ${route}: request body is no longer required`);
    const oldRequestSchema = oldOp.requestBody?.content?.["application/json"]?.schema;
    const nextRequestSchema = nextOp.requestBody?.content?.["application/json"]?.schema;
    if (oldRequestSchema && !nextRequestSchema) issues.push(`${method.toUpperCase()} ${route}: request schema removed`);
    checkSchema(oldRequestSchema, nextRequestSchema, `${method.toUpperCase()} ${route} request`);
    for (const [status, oldResponse] of Object.entries(oldOp.responses ?? {})) {
      if (!has(nextOp.responses, status)) issues.push(`${method.toUpperCase()} ${route}: response status removed (${status})`);
      const oldSchema = oldResponse?.content?.["application/json"]?.schema;
      const nextSchema = nextOp.responses?.[status]?.content?.["application/json"]?.schema;
      if (oldSchema?.$ref && (!nextSchema?.$ref || oldSchema.$ref !== nextSchema.$ref)) issues.push(`${method.toUpperCase()} ${route}: response schema reference changed (${status})`);
      if (oldSchema && !nextSchema) issues.push(`${method.toUpperCase()} ${route}: response schema removed (${status})`);
      if (!oldSchema?.$ref && oldSchema) checkSchema(oldSchema, nextSchema, `${method.toUpperCase()} ${route} response ${status}`);
    }
  }
}

for (const [name, oldSchema] of Object.entries(baseline.components?.schemas ?? {})) {
  checkSchema(oldSchema, spec.components?.schemas?.[name], `component schema ${name}`);
}

if (issues.length) {
  process.stderr.write(`OpenAPI v1 breaking changes detected:\n${issues.map((issue) => `- ${issue}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write("OpenAPI v1 is backward compatible with the reviewed snapshot.\n");
