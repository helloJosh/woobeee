package com.woobeee.mvc.auth.api.request;

/**
 * 본문 전체가 선택이다. access token 은 Authorization 헤더로 오고, refresh token 은 여기로 온다.
 * 검증 애너테이션을 달지 않는다 — 로그아웃은 멱등이라 빈 요청도 성공이어야 한다(AUTH-AC-23).
 */
public record LogoutRequest(
        String refreshToken
) {
}
