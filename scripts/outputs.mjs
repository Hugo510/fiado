#!/usr/bin/env node
// Muestra las salidas de los stacks desplegados (direcciones e identificadores,
// ningún secreto):
//   npm run outputs
//   npm run outputs:demo
import { fail, printOutputs, requireAccount } from "./aws.mjs";

const args = process.argv.slice(2);
const unknown = args.find((arg) => arg !== "--demo");
if (unknown) fail(`Opción desconocida: ${unknown}`);

requireAccount();
if (printOutputs(args.includes("--demo")) === 0) process.exit(1);
