"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Main entry point for homebridge-myleviton
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = exports.LevitonDecoraSmartPlatform = void 0;
var platform_1 = require("./platform");
Object.defineProperty(exports, "LevitonDecoraSmartPlatform", { enumerable: true, get: function () { return platform_1.LevitonDecoraSmartPlatform; } });
// Default export for Homebridge plugin registration
var platform_2 = require("./platform");
Object.defineProperty(exports, "default", { enumerable: true, get: function () { return __importDefault(platform_2).default; } });
//# sourceMappingURL=index.js.map