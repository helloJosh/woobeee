package com.woobeee.mvc.ai.service;

import com.woobeee.mvc.ai.api.request.RunMetrics;
import com.woobeee.mvc.ai.api.response.ClaimResponse;
import com.woobeee.mvc.ai.config.AiProperties;
import com.woobeee.mvc.ai.entity.AiRequestRuns;
import com.woobeee.mvc.ai.entity.AiRequestStatus;
import com.woobeee.mvc.ai.entity.AiRequests;
import com.woobeee.mvc.ai.entity.AiRunOutcome;
import com.woobeee.mvc.ai.exception.AiErrorCode;
import com.woobeee.mvc.ai.exception.AiException;
import com.woobeee.mvc.ai.repository.AiRequestRepository;
import com.woobeee.mvc.ai.repository.AiRequestRunRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** AI-AC-05·06·08·21 — claim·complete·fail·실행 기록. */
class AiWorkerServiceTest {

    private final AiRequestRepository requests = mock(AiRequestRepository.class);
    private final AiRequestRunRepository runs = mock(AiRequestRunRepository.class);
    private final AiFailureHandler failures = mock(AiFailureHandler.class);
    private final AiProperties properties = new AiProperties(null, null, 0, 0, 0, 0L, null, null);
    private AiWorkerServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new AiWorkerServiceImpl(requests, runs, failures, properties);
    }

    private AiRequests request(int attempts, AiRequestStatus status) {
        AiRequests r = mock(AiRequests.class);
        UUID id = UUID.randomUUID();
        when(r.getId()).thenReturn(id);
        when(r.getAttempts()).thenReturn(attempts);
        when(r.getStatus()).thenReturn(status);
        when(r.getText()).thenReturn("GO패스 추가");
        when(r.getImageKeys()).thenReturn(List.of("ai/x/0"));
        when(requests.findById(id)).thenReturn(Optional.of(r));
        return r;
    }

    private static void assertCode(Throwable thrown, AiErrorCode code) {
        assertThat(thrown).isInstanceOfSatisfying(AiException.class,
                ex -> assertThat(ex.errorCode()).isEqualTo(code));
    }

    @Test
    void AI_AC_05_claim_returnsAttemptAndInputsAndGivesTheConfiguredLease() {
        AiRequests r = request(1, AiRequestStatus.PROCESSING);
        when(requests.claim(eq(r.getId()), any(), any())).thenReturn(1);

        ClaimResponse claim = service.claim(r.getId());

        assertThat(claim.attempt()).isEqualTo(1);
        assertThat(claim.text()).isEqualTo("GO패스 추가");
        assertThat(claim.imageKeys()).containsExactly("ai/x/0");
        ArgumentCaptor<LocalDateTime> now = ArgumentCaptor.forClass(LocalDateTime.class);
        ArgumentCaptor<LocalDateTime> lease = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(requests).claim(eq(r.getId()), now.capture(), lease.capture());
        assertThat(Duration.between(now.getValue(), lease.getValue())).isEqualTo(Duration.ofMinutes(5));
    }

    @Test
    void AI_AC_05_claim_conflictWhenNotClaimable() {
        UUID id = UUID.randomUUID();
        when(requests.claim(eq(id), any(), any())).thenReturn(0);

        assertThatThrownBy(() -> service.claim(id)).satisfies(t -> assertCode(t, AiErrorCode.NOT_CLAIMABLE));
    }

    @Test
    void AI_AC_06_complete_staleAttemptRejected() {
        AiRequests r = request(2, AiRequestStatus.PROCESSING);
        when(requests.complete(eq(r.getId()), eq(1), anyString(), any())).thenReturn(0);

        assertThatThrownBy(() -> service.complete(r.getId(), 1, "낡은 보고", null))
                .satisfies(t -> assertCode(t, AiErrorCode.STALE_ATTEMPT));
    }

    @Test
    void AI_AC_06_complete_currentAttemptButNotProcessingIsNotClaimable() {
        AiRequests r = request(2, AiRequestStatus.DRAFTED);
        when(requests.complete(eq(r.getId()), eq(2), anyString(), any())).thenReturn(0);

        assertThatThrownBy(() -> service.complete(r.getId(), 2, "중복 보고", null))
                .satisfies(t -> assertCode(t, AiErrorCode.NOT_CLAIMABLE));
    }

    @Test
    void AI_AC_07_complete_truncatesTheSummary() {
        AiRequests r = request(1, AiRequestStatus.PROCESSING);
        when(requests.complete(eq(r.getId()), eq(1), anyString(), any())).thenReturn(1);

        service.complete(r.getId(), 1, "가".repeat(5000), null);

        ArgumentCaptor<String> summary = ArgumentCaptor.forClass(String.class);
        verify(requests).complete(eq(r.getId()), eq(1), summary.capture(), any());
        assertThat(summary.getValue()).hasSize(4000);
    }

    @Test
    void AI_AC_06_fail_staleAttemptRejectedAndNothingHandled() {
        AiRequests r = request(2, AiRequestStatus.PROCESSING);

        assertThatThrownBy(() -> service.fail(r.getId(), 1, "timeout", null))
                .satisfies(t -> assertCode(t, AiErrorCode.STALE_ATTEMPT));

        verify(failures, never()).failOrDie(any(), anyString(), any());
    }

    @Test
    void AI_AC_08_fail_delegatesToTheFailureHandlerForTheCurrentAttempt() {
        AiRequests r = request(2, AiRequestStatus.PROCESSING);

        service.fail(r.getId(), 2, "timeout", null);

        verify(failures).failOrDie(eq(r), eq("timeout"), any());
    }

    @Test
    void AI_AC_08_fail_unknownOrSettledRequestIsNotClaimable() {
        AiRequests settled = request(2, AiRequestStatus.DRAFTED);

        assertThatThrownBy(() -> service.fail(settled.getId(), 2, "x", null))
                .satisfies(t -> assertCode(t, AiErrorCode.NOT_CLAIMABLE));
        assertThatThrownBy(() -> service.fail(UUID.randomUUID(), anyIntValue(), "x", null))
                .satisfies(t -> assertCode(t, AiErrorCode.NOT_CLAIMABLE));
    }

    private static final RunMetrics METRICS =
            new RunMetrics(41_250L, 6, 1_200L, 340L, 9_000L, 150L, new BigDecimal("0.031250"));

    private AiRequestRuns savedRun() {
        ArgumentCaptor<AiRequestRuns> run = ArgumentCaptor.forClass(AiRequestRuns.class);
        verify(runs).save(run.capture());
        return run.getValue();
    }

    @Test
    void AI_AC_21_complete_recordsOneRunWithTheReportedMetrics() {
        AiRequests r = request(2, AiRequestStatus.PROCESSING);
        when(requests.complete(eq(r.getId()), eq(2), anyString(), any())).thenReturn(1);

        service.complete(r.getId(), 2, "요약", METRICS);

        AiRequestRuns run = savedRun();
        assertThat(run.getRequestId()).isEqualTo(r.getId());
        assertThat(run.getAttempt()).isEqualTo(2);
        assertThat(run.getOutcome()).isEqualTo(AiRunOutcome.COMPLETED);
        assertThat(run.getDurationMs()).isEqualTo(41_250L);
        assertThat(run.getNumTurns()).isEqualTo(6);
        assertThat(run.getInputTokens()).isEqualTo(1_200L);
        assertThat(run.getOutputTokens()).isEqualTo(340L);
        assertThat(run.getCacheReadTokens()).isEqualTo(9_000L);
        assertThat(run.getCacheCreationTokens()).isEqualTo(150L);
        assertThat(run.getCostUsd()).isEqualByComparingTo("0.03125");
        assertThat(run.getCreatedAt()).isNotNull();
    }

    @Test
    void AI_AC_21_complete_withoutMetricsStillRecordsTheRun() {
        AiRequests r = request(1, AiRequestStatus.PROCESSING);
        when(requests.complete(eq(r.getId()), eq(1), anyString(), any())).thenReturn(1);

        service.complete(r.getId(), 1, "요약", null);

        AiRequestRuns run = savedRun();
        assertThat(run.getOutcome()).isEqualTo(AiRunOutcome.COMPLETED);
        assertThat(run.getDurationMs()).isNull();
        assertThat(run.getInputTokens()).isNull();
        assertThat(run.getCostUsd()).isNull();
    }

    @Test
    void AI_AC_21_complete_rejectedReportLeavesNoRun() {
        AiRequests r = request(2, AiRequestStatus.PROCESSING);
        when(requests.complete(eq(r.getId()), eq(1), anyString(), any())).thenReturn(0);

        assertThatThrownBy(() -> service.complete(r.getId(), 1, "낡은 보고", METRICS))
                .satisfies(t -> assertCode(t, AiErrorCode.STALE_ATTEMPT));

        verify(runs, never()).save(any());
    }

    @Test
    void AI_AC_21_fail_recordsAFailedRunWithWhateverMetricsCame() {
        AiRequests r = request(2, AiRequestStatus.PROCESSING);

        service.fail(r.getId(), 2, "timeout", new RunMetrics(600_000L, null, null, null, null, null, null));

        AiRequestRuns run = savedRun();
        assertThat(run.getOutcome()).isEqualTo(AiRunOutcome.FAILED);
        assertThat(run.getAttempt()).isEqualTo(2);
        assertThat(run.getDurationMs()).isEqualTo(600_000L);
        assertThat(run.getInputTokens()).isNull();
        verify(failures).failOrDie(eq(r), eq("timeout"), any());
    }

    @Test
    void AI_AC_21_fail_rejectedReportLeavesNoRun() {
        AiRequests stale = request(2, AiRequestStatus.PROCESSING);
        AiRequests settled = request(2, AiRequestStatus.DRAFTED);

        assertThatThrownBy(() -> service.fail(stale.getId(), 1, "timeout", METRICS))
                .satisfies(t -> assertCode(t, AiErrorCode.STALE_ATTEMPT));
        assertThatThrownBy(() -> service.fail(settled.getId(), 2, "timeout", METRICS))
                .satisfies(t -> assertCode(t, AiErrorCode.NOT_CLAIMABLE));

        verify(runs, never()).save(any());
    }

    private static int anyIntValue() {
        return 1;
    }
}
