package com.woobeee.mvc.ai.api.request;

public record CompleteRequest(int attempt, String summary, RunMetrics metrics) {
}
