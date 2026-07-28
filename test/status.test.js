import test from "node:test";
import assert from "node:assert/strict";
import { healthOf } from "../src/index.js";

test("health is unknown without workflows", () => assert.equal(healthOf([]), "unknown"));
test("a failed workflow makes a repository unhealthy", () => assert.equal(healthOf([{ state: "completed", conclusion: "failure" }]), "unhealthy"));
test("an in-progress workflow is pending", () => assert.equal(healthOf([{ state: "in_progress", conclusion: null }]), "pending"));
test("completed successful workflows are healthy", () => assert.equal(healthOf([{ state: "completed", conclusion: "success" }, { state: "completed", conclusion: "skipped" }]), "healthy"));
