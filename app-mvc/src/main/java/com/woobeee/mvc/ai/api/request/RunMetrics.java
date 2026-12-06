package com.woobeee.mvc.ai.api.request;

import java.math.BigDecimal;

/**
 * 워커가 보고에 함께 싣는 실행 지표(AI-AC-21). 전부 없어도 된다 — 타임아웃으로 죽은 실행은 토큰을 알 수 없고,
 * 구버전 워커는 이 필드 자체를 보내지 않는다.
 */
public record RunMetrics(
        Long durationMs,
        Integer numTurns,
        Long inputTokens,
        Long outputTokens,
        Long cacheReadTokens,
        Long cacheCreationTokens,
        BigDecimal costUsd
) {
}
