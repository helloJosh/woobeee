package com.woobeee.mvc.ai.api.request;

public record FailRequest(int attempt, String error, RunMetrics metrics) {
}
