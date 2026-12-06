package com.woobeee.mvc.ai.repository;

import com.woobeee.mvc.ai.entity.AiRequestRuns;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

/** 실행 기록(AI-AC-21). 쌓기만 한다. */
public interface AiRequestRunRepository extends JpaRepository<AiRequestRuns, Long> {

    List<AiRequestRuns> findByRequestIdOrderById(UUID requestId);
}
