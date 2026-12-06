package com.woobeee.mvc.ai.service;

import com.woobeee.mvc.ai.api.request.RunMetrics;
import com.woobeee.mvc.ai.api.response.ClaimResponse;

import java.util.UUID;

/** 워커가 내부 API 로 쓰는 쪽. 모든 보고는 claim 이 준 {@code attempt} 가 현재와 같을 때만 받는다(펜싱). */
public interface AiWorkerService {

    /** 잡을 수 없으면(이미 처리됐거나 리스가 살아 있음) 409 {@code ai_notClaimable}. */
    ClaimResponse claim(UUID id);

    /** {@code metrics} 는 없어도 된다(null). 받아들인 보고마다 실행 기록이 한 줄 남는다(AI-AC-21). */
    void complete(UUID id, int attempt, String summary, RunMetrics metrics);

    void fail(UUID id, int attempt, String error, RunMetrics metrics);
}
