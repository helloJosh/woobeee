package com.woobeee.mvc.ai.entity;

import com.woobeee.mvc.ai.api.request.RunMetrics;
import jakarta.persistence.*;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * 워커가 보고한 실행 한 번(AI-AC-21). 쌓기만 하고 고치지 않는다 — 응답시간·토큰·비용을 나중에 집계하기 위한 기록이다.
 * 지표는 전부 비어 있을 수 있다(타임아웃, 구버전 워커).
 */
@Getter
@Entity
@Table(name = "ai_request_runs")
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class AiRequestRuns {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, updatable = false)
    private UUID requestId;

    @Column(nullable = false, updatable = false)
    private int attempt;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20, updatable = false)
    private AiRunOutcome outcome;

    private Long durationMs;

    private Integer numTurns;

    private Long inputTokens;

    private Long outputTokens;

    private Long cacheReadTokens;

    private Long cacheCreationTokens;

    @Column(precision = 12, scale = 6)
    private BigDecimal costUsd;

    @Column(nullable = false, updatable = false)
    private LocalDateTime createdAt;

    public static AiRequestRuns record(UUID requestId, int attempt, AiRunOutcome outcome,
                                       RunMetrics metrics, LocalDateTime now) {
        AiRequestRuns run = new AiRequestRuns();
        run.requestId = requestId;
        run.attempt = attempt;
        run.outcome = outcome;
        run.createdAt = now;
        if (metrics != null) {
            run.durationMs = metrics.durationMs();
            run.numTurns = metrics.numTurns();
            run.inputTokens = metrics.inputTokens();
            run.outputTokens = metrics.outputTokens();
            run.cacheReadTokens = metrics.cacheReadTokens();
            run.cacheCreationTokens = metrics.cacheCreationTokens();
            run.costUsd = metrics.costUsd();
        }
        return run;
    }
}
