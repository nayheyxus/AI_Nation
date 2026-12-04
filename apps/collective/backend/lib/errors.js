'use strict';

class CancelledError extends Error {
  constructor(message = 'Cancelled by Stop.') {
    super(message);
    this.name = 'CancelledError';
  }
}

class ProviderError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'ProviderError';
    this.info = info;
  }
}

class ToolError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'ToolError';
    this.info = info;
  }
}

module.exports = { CancelledError, ProviderError, ToolError };
