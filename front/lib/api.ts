"use client"

import {
    ApiResponse,
    CartResponse,
    GetCommentResponse,
    GetPostResponse,
    GetPostsResponse,
    GoogleAuthorizationResponse,
    MemberProfile,
    PresignedUploadResponse,
    PostCommentRequest,
    ProductCreateRequest,
    ProductCreateResponse,
    ProductListResponse,
    ProductSummary,
    ProductsParams,
    PostsParams,
    TokenResponse
} from "./types"
import { normalizeTree, type ScheduleIssue, type ScheduleStatus, type ScheduleTree } from "@/lib/schedule"
import {getFriendlyErrorMessage} from "@/lib/errors/error-utils";
import type {
    PokemonComment,
    PokemonHome,
    PokemonHost,
    PokemonManagedProduct,
    PokemonMyOrder,
    PokemonOrder,
    PokemonOrderDetail,
    PokemonOrderStatus,
    PokemonRound,
    PokemonRoundBoard,
    PokemonRoundStatus,
} from "@/lib/pokemon";
import {describeHttpFailure} from "@/lib/errors/http-failure";
import type {AiRequest} from "@/lib/ai";

// API 기본 설정
// 빈 문자열 = 동일 오리진. Next rewrites(next.config.mjs)가 /api/auth, /api/back -> app-mvc 로
// 프록시한다. 브라우저는 백엔드를 직접 호출하지 않는다.
const API_BASE_URL = ""
const REFRESH_ENDPOINT = "/api/auth/refresh-tokens"

// refresh 까지 실패한 인증 만료. 호출부(예: 글 편집기)가 이 값으로 구분해
// 재로그인 유도 UI 를 그린다 — 문자열 비교가 계약이므로 여기서만 정의한다.
export const AUTH_EXPIRED_MESSAGE = "인증이 만료되었습니다. 다시 로그인해 주세요."


export class HttpError extends Error {
    status: number
    data: any
    constructor(status: number, message: string, data?: any) {
        super(message)
        this.status = status
        this.data = data
    }
}

// 토큰 관리
export const tokenManager = {
    getToken: () => {
        if (typeof window !== "undefined") {
            return localStorage.getItem("accessToken")
        }
        return null
    },

    setToken: (token: string) => {
        if (typeof window !== "undefined") {
            localStorage.setItem("accessToken", token)
        }
    },

    getRefreshToken: () => {
        if (typeof window !== "undefined") {
            return localStorage.getItem("refreshToken")
        }
        return null
    },

    setRefreshToken: (token: string) => {
        if (typeof window !== "undefined") {
            localStorage.setItem("refreshToken", token)
        }
    },

    setTokens: (tokens: TokenResponse) => {
        tokenManager.setToken(tokens.accessToken)
        tokenManager.setRefreshToken(tokens.refreshToken)
        if (typeof window !== "undefined") {
            if (tokens.memberId !== undefined) {
                localStorage.setItem("authMemberId", String(tokens.memberId))
            }
            if (tokens.role) {
                localStorage.setItem("authRole", tokens.role)
            }
        }
    },

    getMemberId: () => {
        if (typeof window === "undefined") {
            return null
        }

        const value = localStorage.getItem("authMemberId")
        return value ? Number(value) : null
    },

    getRole: () => {
        if (typeof window !== "undefined") {
            return localStorage.getItem("authRole")
        }
        return null
    },

    /**
     * 액세스 토큰만 버린다. 리프레시 토큰과 신원(memberId·role)은 남긴다.
     *
     * <p>{@link removeToken} 과 나눠 둔 이유: "이 액세스 토큰은 죽었다" 와 "이 세션은 끝났다"
     * 는 전혀 다른 사건인데, 하나뿐이던 시절에는 앞엣것을 만날 때마다 뒤엣것을 실행했다.
     * 만료된 액세스 토큰은 <b>리프레시 토큰이 고칠 수 있는</b> 상태다 — 함께 지워 버리면
     * 고칠 수단까지 없애고 사용자를 blog·auth 에서도 조용히 로그아웃시킨다.
     *
     * <p>이것만 지우면 다음 인증 요청이 401 을 받고 {@code refreshAccessToken} 이 리프레시
     * 토큰으로 새 액세스 토큰을 받아 온다 — 사용자는 아무것도 눈치채지 못한다. 리프레시까지
     * 죽어 있었다면 그때 {@code handleUnauthorized} 가 정식으로 세션을 끝낸다.
     */
    removeAccessToken: () => {
        if (typeof window !== "undefined") {
            localStorage.removeItem("accessToken")
        }
    },

    /** 세션 전체를 끝낸다. 로그아웃과 갱신까지 실패한 401 이 쓴다. */
    removeToken: () => {
        if (typeof window !== "undefined") {
            localStorage.removeItem("accessToken")
            localStorage.removeItem("refreshToken")
            localStorage.removeItem("authMemberId")
            localStorage.removeItem("authRole")
        }
    },
}

const isApiSuccessful = (response: ApiResponse<unknown>) => {
    return response.header.successful ?? response.header.isSuccessful ?? false
}

const getDevice = () => {
    if (typeof window === "undefined") {
        return "web"
    }

    const stored = localStorage.getItem("authDevice")
    if (stored) {
        return stored
    }

    const randomValue = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
    const device = `web:${randomValue}`
    localStorage.setItem("authDevice", device)
    return device
}

const getLanguage = () => {
    let lang = "ko-KR"
    if (typeof window !== "undefined") {
        const stored = localStorage.getItem("lang")
        if (stored === "ko-KR" || stored === "en-US") {
            lang = stored
        }
    }
    return lang
}

const handleUnauthorized = () => {
    tokenManager.removeToken()
    if (typeof window !== "undefined") {
        alert("인증만료되었습니다. 다시 로그인해주세요")
        window.location.reload()
    }
}

let refreshPromise: Promise<boolean> | null = null

const refreshAccessToken = async (): Promise<boolean> => {
    if (refreshPromise) {
        return refreshPromise
    }

    refreshPromise = (async () => {
        const refreshToken = tokenManager.getRefreshToken()
        if (!refreshToken) {
            return false
        }

        try {
            const response = await fetch(`${API_BASE_URL}${REFRESH_ENDPOINT}`, {
                method: "POST",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    "X-Lang": getLanguage(),
                },
                body: JSON.stringify({
                    refreshToken,
                    device: getDevice(),
                }),
            })

            if (!response.ok) {
                return false
            }

            const json: ApiResponse<TokenResponse> = await response.json()
            if (!isApiSuccessful(json) || !json.data?.accessToken || !json.data?.refreshToken) {
                return false
            }

            tokenManager.setTokens(json.data)
            return true
        } catch (error) {
            console.error("Token refresh failed:", error)
            return false
        } finally {
            refreshPromise = null
        }
    })()

    return refreshPromise
}

const shouldTryRefresh = (endpoint: string) => {
    return ![
        "/api/auth/login",
        "/api/auth/signup",
        "/api/auth/callback-google",
        "/api/auth/logout",
        REFRESH_ENDPOINT,
    ].includes(endpoint)
}

// API 요청 함수
// @ts-ignore
export const apiRequest = async (
    endpoint: string,
    options: RequestInit = {},
    retryOnUnauthorized = true,
    // 옵션 객체로 받는다 — 불리언 두 개가 나란히 놓이면(`true, true`) 호출부에서 어느 쪽이
    // 무엇인지 알 수 없고, 플래그가 하나 더 늘 때마다 나빠진다.
    // 기본값은 기존 호출부(blog/auth/cart/product) 동작을 그대로 유지한다.
    // 화면에 인라인 에러를 직접 그리는 호출부만 suppressAlert 를 켠다.
    //
    // suppressUnauthorizedHandler: 401(그리고 갱신 실패) 때 전역 세션 만료 처리를 건너뛴다.
    // 그 처리는 토큰을 전부 지우고 alert 를 띄운 뒤 페이지를 새로고침한다 — 사용자가 직접
    // 누른 요청에는 맞지만, **화면 뒤에서 도는 확인용 호출**에는 재앙이다. 화면 뒤에서 도는 배경 호출 하나가 멀쩡히 돌아가는 판을 통째로 날려 버린다.
    // 켜면 그냥 던진다 — 호출부가 조용히 대체 경로로 가면 된다.
    {
        suppressAlert = false,
        suppressUnauthorizedHandler = false,
    }: { suppressAlert?: boolean; suppressUnauthorizedHandler?: boolean } = {}
) => {
    const url = `${API_BASE_URL}${endpoint}`
    const token = tokenManager.getToken()
    const lang = getLanguage()

    const config: RequestInit = {
        ...options,
        credentials: "include",
        headers: {
            // multipart(FormData)는 브라우저가 boundary 포함 Content-Type을 직접 정해야 한다
            ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
            "X-Lang": lang,                  // ▼ 여기서 무조건 X-Lang 넣어줌
            ...(token && { Authorization: `Bearer ${token}` }),
            ...options.headers,
        },
    }

    try {
        const response = await fetch(url, config)

        // 응답 자체는 왔지만 HTTP 에러인 경우
        if (!response.ok) {
            if (response.status === 401) {
                const canRefresh = shouldTryRefresh(endpoint)
                if (retryOnUnauthorized && canRefresh) {
                    const refreshed = await refreshAccessToken()
                    if (refreshed) {
                        return apiRequest(endpoint, options, false, {
                            suppressAlert,
                            suppressUnauthorizedHandler,
                        })
                    }
                }

                // 토큰을 지우지도, alert 를 띄우지도, 새로고침하지도 않는다. 배경 호출
                // 하나가 세션과 화면을 함께 끝내면 안 된다.
                if (suppressUnauthorizedHandler) {
                    throw new Error(AUTH_EXPIRED_MESSAGE)
                }

                if (canRefresh) {
                    handleUnauthorized()
                } else {
                    tokenManager.removeToken()
                }
                throw new Error(AUTH_EXPIRED_MESSAGE)
            }
            let code = "unknown"
            // 413 은 본문이 비어 있어 아래 코드 기반 지도를 쓸 수 없다 — 컨테이너가 multipart
            // 를 파싱하다 상한에서 끊으므로 ApiResponse 봉투가 만들어지기 전에 응답이 나간다.
            let description = describeHttpFailure(response.status) ?? "요청에 실패했습니다."

            try {
                const errorData = await response.json()
                const header = errorData?.header
                const failed = header?.successful === false || header?.isSuccessful === false
                code = failed ? header?.message ?? "unknown" : "unknown"
                description = getFriendlyErrorMessage(code)

                console.log(description)
                if (!suppressAlert) {
                    alert(description)
                }
            } catch {
            }

            throw new Error(description)
        }
        return response
    } catch (error) {
        // 취소는 실패가 아니다. 라우트 이동마다 "API request failed" 가 찍히면 진짜 오류가
        // 묻힌다. 호출부도 이 경우를 무시하도록 되어 있다.
        if (!(error instanceof DOMException && error.name === "AbortError")) {
            console.error("API request failed:", error)
        }
        throw error
    }
}

export type UploadProgressHandler = (loadedBytes: number, totalBytes: number) => void

// fetch는 업로드 진행률을 주지 않는다 — 대용량 multipart(게시글 첨부)만 XHR로 보낸다.
// apiRequest와 동일하게 401이면 refresh 후 한 번 재시도한다.
const uploadRequest = async (
    endpoint: string,
    method: "POST" | "PUT",
    form: FormData,
    onProgress?: UploadProgressHandler,
    retryOnUnauthorized = true,
): Promise<ApiResponse<void>> => {
    const send = () =>
        new Promise<{ status: number; json: ApiResponse<void> | null }>((resolve, reject) => {
            const xhr = new XMLHttpRequest()
            xhr.open(method, `${API_BASE_URL}${endpoint}`)
            xhr.withCredentials = true
            const token = tokenManager.getToken()
            if (token) {
                xhr.setRequestHeader("Authorization", `Bearer ${token}`)
            }
            xhr.setRequestHeader("X-Lang", getLanguage())
            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                    onProgress?.(event.loaded, event.total)
                }
            }
            xhr.onload = () => {
                let json: ApiResponse<void> | null = null
                try {
                    json = JSON.parse(xhr.responseText)
                } catch {
                }
                resolve({ status: xhr.status, json })
            }
            xhr.onerror = () => reject(new Error("네트워크 오류로 업로드에 실패했습니다."))
            xhr.send(form)
        })

    const result = await send()

    if (result.status === 401 && retryOnUnauthorized) {
        const refreshed = await refreshAccessToken()
        if (refreshed) {
            return uploadRequest(endpoint, method, form, onProgress, false)
        }
        throw new Error(AUTH_EXPIRED_MESSAGE)
    }

    if (result.json === null) {
        throw new Error(
            describeHttpFailure(result.status)
            ?? `업로드에 실패했습니다. (HTTP ${result.status})`,
        )
    }
    return result.json
}

// 인증 API
export const authAPI = {
    startGoogleLogin: async (): Promise<GoogleAuthorizationResponse> => {
        const response = await apiRequest("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({
                device: getDevice(),
            }),
        })
        const json: ApiResponse<GoogleAuthorizationResponse> = await response.json()
        if (!isApiSuccessful(json)) {
            throw new Error(json.header.message || "Google 로그인 시작에 실패했습니다.")
        }

        return json.data
    },

    startSignup: async (nickname: string): Promise<GoogleAuthorizationResponse> => {
        const response = await apiRequest("/api/auth/signup", {
            method: "POST",
            body: JSON.stringify({
                nickname,
                termsAgreed: true,
                privacyPolicyAgreed: true,
                device: getDevice(),
            }),
        })
        const json: ApiResponse<GoogleAuthorizationResponse> = await response.json()
        if (!isApiSuccessful(json)) {
            throw new Error(json.header.message || "Google 회원가입 시작에 실패했습니다.")
        }

        return json.data
    },

    completeGoogleAuthorization: async (code: string, state: string): Promise<ApiResponse<TokenResponse>> => {
        const controller = new AbortController()
        const timeoutId = window.setTimeout(() => controller.abort(), 15000)

        let response: Response | null = null
        try {
            response = await apiRequest("/api/auth/callback-google", {
                method: "POST",
                body: JSON.stringify({ code, state }),
                signal: controller.signal,
            })
        } finally {
            window.clearTimeout(timeoutId)
        }

        if (!response) {
            throw new Error("Google 로그인 처리에 실패했습니다.")
        }

        const json: ApiResponse<TokenResponse> = await response.json()
        if (!isApiSuccessful(json) || !json.data?.accessToken || !json.data?.refreshToken) {
            throw new Error(json.header.message || "Google 로그인 처리에 실패했습니다.")
        }

        return json
    },

    /**
     * 로그아웃. 서버가 두 토큰을 Redis 에서 지워야 진짜 로그아웃이다 — 브라우저에서만 지우면
     * 복사된 토큰이 TTL(리프레시는 30일)까지 살아 있다.
     *
     * <p>액세스 토큰은 헤더로, 리프레시 토큰은 본문으로 보낸다. 액세스 토큰이 이미 만료돼
     * 없어도 리프레시 토큰은 보내야 한다(AUTH-AC-23). 서버 호출이 실패해도 로컬 토큰은
     * 반드시 지운다 — 네트워크가 끊겼다고 로그아웃 버튼이 듣지 않으면 안 된다.
     */
    logout: async () => {
        const accessToken = tokenManager.getToken()
        const refreshToken = tokenManager.getRefreshToken()
        try {
            await fetch(`${API_BASE_URL}/api/auth/logout`, {
                method: "POST",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    "X-Lang": getLanguage(),
                    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
                },
                body: JSON.stringify(refreshToken ? { refreshToken } : {}),
            })
        } finally {
            tokenManager.removeToken()
        }
    },

    me: async (): Promise<MemberProfile> => {
        const response = await apiRequest("/api/auth/me")
        const json: ApiResponse<MemberProfile> = await response.json()
        if (!isApiSuccessful(json)) {
            throw new Error(json.header.message || "프로필을 불러오지 못했습니다.")
        }
        return json.data
    },

    /**
     * 프로필 이미지 업로드/교체. 갱신된 프로필을 돌려준다.
     *
     * multipart 로 앱에 보낸다 — 전에는 presigned PUT 으로 브라우저가 MinIO 에 직접 붙었는데,
     * 그 URL 의 호스트는 서버용 S3_ENDPOINT 에서 나와 프로덕션 브라우저가 열 수 없었다.
     *
     * suppressAlert: 마이페이지가 오류를 그 자리에 인라인으로 그린다. 켜지 않으면 같은 실패가
     * 네이티브 대화상자와 인라인 문구로 두 번 안내된다.
     */
    uploadProfileImage: async (file: File): Promise<MemberProfile> => {
        const form = new FormData()
        form.append("file", file)

        const response = await apiRequest(
            "/api/auth/me/profile-image",
            { method: "POST", body: form },
            true,
            { suppressAlert: true },
        )
        const json: ApiResponse<MemberProfile> = await response.json()
        if (!isApiSuccessful(json)) {
            throw new Error(json.header.message || "프로필 이미지를 저장하지 못했습니다.")
        }
        return json.data
    },

    deleteProfileImage: async (): Promise<void> => {
        await apiRequest(
            "/api/auth/me/profile-image",
            { method: "DELETE" },
            true,
            { suppressAlert: true },
        )
    },
}

export const categoryAPI = {
    categories: async () => {
        const response = await apiRequest("/api/back/categories", {
            method: "GET"
        })

        if (!response.ok) {
            const error = await response.json()
            throw new Error(error.message || "카테고리 조회 실패.")
        }

        const json = await response.json()
        return json.data
    }
}

/** BLOG-AC-22 — 인기 태그(글 수 내림차순). 공개 GET. */
export interface PopularTag {
    id: number
    name: string
    count: number
}

export const tagsAPI = {
    popular: async (limit = 20): Promise<PopularTag[]> => {
        const response = await apiRequest(`/api/back/tags?limit=${limit}`, { method: "GET" }, true, { suppressAlert: true })
        const json: ApiResponse<PopularTag[]> = await response.json()
        if (!isApiSuccessful(json)) {
            throw new Error(json.header?.message || "태그를 가져오는데 실패했습니다.")
        }
        return json.data ?? []
    },
}

export const postsAPI = {
    getPosts: async (params: PostsParams = {}): Promise<GetPostsResponse> => {
        const searchParams = new URLSearchParams()

        if (params.page !== undefined) searchParams.append("page", String(params.page))
        if (params.size !== undefined) searchParams.append("size", String(params.size))
        if (params.q && params.q.trim() !== "") {
            searchParams.append("q", params.q)
        }
        if (params.categoryId !== undefined && params.categoryId !== null) {
            searchParams.append("categoryId", String(params.categoryId))
        }
        if (params.tag && params.tag.trim() !== "") {
            searchParams.append("tag", params.tag.trim())
        }

        const response = await apiRequest(`/api/back/posts?${searchParams.toString()}`, {
            method: "GET"
        })

        if (!response.ok) {
            const error = await response.json()
            throw new Error(error.message || "포스트를 가져오는데 실패했습니다.")
        }

        const apiResponse: ApiResponse<GetPostsResponse> = await response.json()

        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "포스트를 가져오는데 실패했습니다.")
        }

        return apiResponse.data
    },

    /**
     * signal: 호출부가 요청을 취소할 수 있게 받는다. 글 상세 훅이 언마운트·postId 변경 시
     * 취소해, 늦게 도착한 응답이 이미 떠난 화면에 상태를 쓰는 것을 막는다.
     */
    getPost: async (postId: number, signal?: AbortSignal): Promise<GetPostResponse> => {
        const res = await apiRequest(`/api/back/posts/${postId}`, {
            method: "GET",
            signal,
        })

        if (!res.ok) {
            throw new Error("Failed to fetch post")
        }

        const data: ApiResponse<GetPostResponse> = await res.json()
        return data.data
    },

    // 수정 화면용 — 언어별 원문을 각각 받아온다 (서버는 Accept-Language로 언어를 고른다)
    getPostByLocale: async (postId: number, locale: "ko-KR" | "en"): Promise<GetPostResponse> => {
        const res = await apiRequest(`/api/back/posts/${postId}`, {
            method: "GET",
            headers: { "Accept-Language": locale },
        })

        if (!res.ok) {
            throw new Error("Failed to fetch post")
        }

        const data: ApiResponse<GetPostResponse> = await res.json()
        return data.data
    },

    createPost: async (form: FormData, onProgress?: UploadProgressHandler): Promise<void> => {
        const json = await uploadRequest("/api/back/posts", "POST", form, onProgress)
        if (!isApiSuccessful(json)) {
            throw new Error(json.header?.message || "글 저장에 실패했습니다.")
        }
    },

    updatePost: async (postId: number, form: FormData, onProgress?: UploadProgressHandler): Promise<void> => {
        const json = await uploadRequest(`/api/back/posts/${postId}`, "PUT", form, onProgress)
        if (!isApiSuccessful(json)) {
            throw new Error(json.header?.message || "글 수정에 실패했습니다.")
        }
    },

    deletePost: async (postId: number): Promise<void> => {
        const response = await apiRequest(`/api/back/posts/${postId}`, {
            method: "DELETE",
        })

        const json: ApiResponse<void> = await response.json()
        if (!isApiSuccessful(json)) {
            throw new Error(json.header.message || "글 삭제에 실패했습니다.")
        }
    },
}

export interface ProjectBody {
    name: string
    status?: ScheduleStatus
    startDate?: string | null
    endDate?: string | null
}

export interface MilestoneBody extends ProjectBody {
    projectId?: number
    parentId?: number | null
}

export interface TaskBody extends ProjectBody {
    projectId?: number
    milestoneId?: number | null
    /** "HH:mm" — 선택 (SCHEDULE-AC-34). */
    startTime?: string | null
    endTime?: string | null
    /** 시작 전 알림(분) — PUT 은 집합을 통째로 교체 (SCHEDULE-AC-35). */
    reminders?: number[]
    /** 생성: 선택(없으면 서버 자동 배정). 수정: null/생략이면 기존 값 유지 (SCHEDULE-AC-09/10). */
    color?: string
}

async function scheduleRequest<T>(endpoint: string, method: string, body?: unknown): Promise<T> {
    const response = await apiRequest(endpoint, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })

    const json: ApiResponse<T> = await response.json()
    if (!isApiSuccessful(json)) {
        throw new Error(json.header?.message || "일정 요청에 실패했습니다.")
    }
    return json.data
}

export const scheduleAPI = {
    getTree: (): Promise<ScheduleTree> =>
        scheduleRequest<ScheduleTree>("/api/back/schedule/tree", "GET").then(normalizeTree),

    createProject: (body: ProjectBody) =>
        scheduleRequest("/api/back/schedule/projects", "POST", body),
    updateProject: (projectId: number, body: ProjectBody) =>
        scheduleRequest(`/api/back/schedule/projects/${projectId}`, "PUT", body),
    deleteProject: (projectId: number) =>
        scheduleRequest(`/api/back/schedule/projects/${projectId}`, "DELETE"),

    createMilestone: (body: MilestoneBody) =>
        scheduleRequest("/api/back/schedule/milestones", "POST", body),
    updateMilestone: (milestoneId: number, body: MilestoneBody) =>
        scheduleRequest(`/api/back/schedule/milestones/${milestoneId}`, "PUT", body),
    deleteMilestone: (milestoneId: number) =>
        scheduleRequest(`/api/back/schedule/milestones/${milestoneId}`, "DELETE"),

    createTask: (body: TaskBody) =>
        scheduleRequest("/api/back/schedule/tasks", "POST", body),
    updateTask: (taskId: number, body: TaskBody) =>
        scheduleRequest(`/api/back/schedule/tasks/${taskId}`, "PUT", body),
    deleteTask: (taskId: number) =>
        scheduleRequest(`/api/back/schedule/tasks/${taskId}`, "DELETE"),

    // SCHEDULE-AC-40 — 할 일 밑 이슈사항
    createIssue: (taskId: number, content: string): Promise<ScheduleIssue> =>
        scheduleRequest(`/api/back/schedule/tasks/${taskId}/issues`, "POST", { content }),
    updateIssue: (issueId: number, body: { content: string; resolved: boolean }): Promise<ScheduleIssue> =>
        scheduleRequest(`/api/back/schedule/issues/${issueId}`, "PUT", body),
    deleteIssue: (issueId: number) =>
        scheduleRequest(`/api/back/schedule/issues/${issueId}`, "DELETE"),

    getNotification: (): Promise<{ webhookUrl: string | null }> =>
        scheduleRequest("/api/back/schedule/notification", "GET"),
    updateNotification: (webhookUrl: string): Promise<{ webhookUrl: string | null }> =>
        scheduleRequest("/api/back/schedule/notification", "PUT", { webhookUrl }),
    deleteNotification: () =>
        scheduleRequest("/api/back/schedule/notification", "DELETE"),
}

/* ===== AI 요청하기 =====
 * 로그인 사용자만 쓴다. 글과 이미지는 multipart(FormData)로 보내므로 본문을 JSON 으로 감싸지 않는다.
 * 화면이 인라인으로 안내하고, 폴링은 화면 뒤에서 도는 호출이라 401 에도 세션을 끝내지 않는다. */

async function aiRequest<T>(endpoint: string, method: string, body?: FormData): Promise<T> {
    const response = await apiRequest(
        endpoint,
        { method, ...(body ? { body } : {}) },
        true,
        { suppressAlert: true, suppressUnauthorizedHandler: true },
    )

    const json: ApiResponse<T> = await response.json()
    if (!isApiSuccessful(json)) {
        throw new Error(getFriendlyErrorMessage(json.header?.message))
    }
    return json.data
}

export const aiAPI = {
    /** 내 가장 최근 요청. 없으면 null — 새로고침해도 진행 중인 요청을 다시 찾는다. */
    latest: async (): Promise<AiRequest | null> =>
        (await aiRequest<AiRequest | null | undefined>("/api/back/ai/requests/latest", "GET")) ?? null,

    get: (id: string): Promise<AiRequest> => aiRequest<AiRequest>(`/api/back/ai/requests/${id}`, "GET"),

    create: (form: FormData): Promise<AiRequest> => aiRequest<AiRequest>("/api/back/ai/requests", "POST", form),

    retry: (id: string): Promise<AiRequest> => aiRequest<AiRequest>(`/api/back/ai/requests/${id}/retry`, "POST"),

    apply: (id: string, actionId: number): Promise<AiRequest> =>
        aiRequest<AiRequest>(`/api/back/ai/requests/${id}/actions/${actionId}/apply`, "POST"),

    reject: (id: string, actionId: number): Promise<AiRequest> =>
        aiRequest<AiRequest>(`/api/back/ai/requests/${id}/actions/${actionId}/reject`, "POST"),
}

/* ===== 포켓코인 공동구매 =====
 * 조회와 신청은 공개다 — 비회원도 쓸 수 있어야 하므로 토큰이 없어도 그냥 보낸다.
 * suppressAlert 를 켜는 이유는 game API 와 같다: 이 화면은 인라인 배너로 안내한다. */

async function pokemonRequest<T>(endpoint: string, method: string, body?: unknown): Promise<T> {
    const response = await apiRequest(
        endpoint,
        { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
        true,
        { suppressAlert: true, suppressUnauthorizedHandler: true },
    )

    const json: ApiResponse<T> = await response.json()
    if (!isApiSuccessful(json)) {
        throw new Error(getFriendlyErrorMessage(json.header?.message))
    }
    return json.data
}

export interface PokemonOrderBody {
    /** 비회원만 쓴다. 로그인 신청이면 서버가 닉네임으로 덮는다. */
    applicantName?: string
    depositorName?: string
    donationKrw: number
    /** 상품표에 없는 것을 위한 자유 입력 금액(차수 통화). 서버 필드명은 extraInr 로 남아 있다. */
    extraInr: number
    memo?: string
    items: { productId: number; quantity: number }[]
}

export interface PokemonRoundBody {
    title?: string
    currency: string
    /** 비우면 주최자 기본 계좌를 쓴다. */
    bankAccount?: string
    deadline?: string | null
    memo?: string
}

export interface PokemonProductBody {
    name: string
    currency: string
    price: number
    coins: number
    active: boolean
}

export const pokemonAPI = {
    /* 첫 화면 · 주최자 */
    getHome: (): Promise<PokemonHome> =>
        pokemonRequest<PokemonHome>("/api/back/pokemon/home", "GET"),

    getHost: (handle: string): Promise<PokemonHost> =>
        pokemonRequest<PokemonHost>(`/api/back/pokemon/hosts/${encodeURIComponent(handle)}`, "GET"),

    claimHandle: (handle: string): Promise<PokemonHost> =>
        pokemonRequest<PokemonHost>("/api/back/pokemon/hosts", "POST", { handle }),

    /** 주최자 설정 — 기본 입금 계좌. 차수를 열 때 자동으로 채워진다. */
    updateHostSettings: (bankAccount: string): Promise<PokemonHost> =>
        pokemonRequest<PokemonHost>("/api/back/pokemon/hosts/me", "PUT", { bankAccount }),

    /* 차수 */
    openRound: (body: PokemonRoundBody): Promise<PokemonRound> =>
        pokemonRequest<PokemonRound>("/api/back/pokemon/rounds", "POST", body),

    getRoundBoard: (handle: string, sequence: number): Promise<PokemonRoundBoard> =>
        pokemonRequest<PokemonRoundBoard>(
            `/api/back/pokemon/hosts/${encodeURIComponent(handle)}/rounds/${sequence}`, "GET"),

    updateRound: (roundId: number, body: Omit<PokemonRoundBody, "currency">): Promise<PokemonRound> =>
        pokemonRequest<PokemonRound>(`/api/back/pokemon/rounds/${roundId}`, "PUT", body),

    changeRoundStatus: (roundId: number, status: PokemonRoundStatus): Promise<PokemonRound> =>
        pokemonRequest<PokemonRound>(`/api/back/pokemon/rounds/${roundId}/status`, "PATCH", { status }),

    deleteRound: (roundId: number): Promise<void> =>
        pokemonRequest<void>(`/api/back/pokemon/rounds/${roundId}`, "DELETE"),

    /* 신청서 */
    createOrder: (roundId: number, body: PokemonOrderBody): Promise<PokemonOrder> =>
        pokemonRequest<PokemonOrder>(`/api/back/pokemon/rounds/${roundId}/orders`, "POST", body),

    /** 마이페이지 — 내가 낸 신청서를 차수·주최자 주소와 함께. 로그인 필수. */
    getMyOrders: (): Promise<PokemonMyOrder[]> =>
        pokemonRequest<PokemonMyOrder[]>("/api/back/pokemon/orders/me", "GET"),

    getOrder: (orderId: number): Promise<PokemonOrderDetail> =>
        pokemonRequest<PokemonOrderDetail>(`/api/back/pokemon/orders/${orderId}`, "GET"),

    updateOrder: (orderId: number, body: PokemonOrderBody): Promise<PokemonOrder> =>
        pokemonRequest<PokemonOrder>(`/api/back/pokemon/orders/${orderId}`, "PUT", body),

    changeStatus: (orderId: number, status: PokemonOrderStatus): Promise<PokemonOrder> =>
        pokemonRequest<PokemonOrder>(`/api/back/pokemon/orders/${orderId}/status`, "PATCH", { status }),

    deleteOrder: (orderId: number): Promise<void> =>
        pokemonRequest<void>(`/api/back/pokemon/orders/${orderId}`, "DELETE"),

    /* 댓글 */
    createComment: (orderId: number, body: { content: string }) =>
        pokemonRequest(`/api/back/pokemon/orders/${orderId}/comments`, "POST", body),

    updateComment: (commentId: number, body: { content: string }): Promise<PokemonComment> =>
        pokemonRequest<PokemonComment>(`/api/back/pokemon/comments/${commentId}`, "PUT", body),

    deleteComment: (commentId: number): Promise<void> =>
        pokemonRequest<void>(`/api/back/pokemon/comments/${commentId}`, "DELETE"),

    /* 차수 상품표 — 차수마다 따로 고친다 */
    getRoundProducts: (roundId: number): Promise<PokemonManagedProduct[]> =>
        pokemonRequest<PokemonManagedProduct[]>(`/api/back/pokemon/rounds/${roundId}/products`, "GET"),

    createRoundProduct: (roundId: number, body: PokemonProductBody): Promise<PokemonManagedProduct> =>
        pokemonRequest<PokemonManagedProduct>(`/api/back/pokemon/rounds/${roundId}/products`, "POST", body),

    /** 내 상품표(틀)에서 그 차수로 복사. 이미 있는 이름은 건너뛴다. */
    copyTemplateInto: (roundId: number): Promise<PokemonManagedProduct[]> =>
        pokemonRequest<PokemonManagedProduct[]>(
            `/api/back/pokemon/rounds/${roundId}/products/from-template`, "POST"),

    /* 내 상품표(틀) — 차수를 열 때 복사되는 원본 */
    getManagedProducts: (): Promise<PokemonManagedProduct[]> =>
        pokemonRequest<PokemonManagedProduct[]>("/api/back/pokemon/products", "GET"),

    createProduct: (body: PokemonProductBody): Promise<PokemonManagedProduct> =>
        pokemonRequest<PokemonManagedProduct>("/api/back/pokemon/products", "POST", body),

    updateProduct: (productId: number, body: PokemonProductBody): Promise<PokemonManagedProduct> =>
        pokemonRequest<PokemonManagedProduct>(`/api/back/pokemon/products/${productId}`, "PUT", body),

    deleteProduct: (productId: number): Promise<void> =>
        pokemonRequest<void>(`/api/back/pokemon/products/${productId}`, "DELETE"),
}

export const productAPI = {
    getProducts: async (params: ProductsParams = {}): Promise<ProductListResponse> => {
        const searchParams = new URLSearchParams()

        searchParams.append("page", String(params.page ?? 0))
        searchParams.append("size", String(params.size ?? 16))
        if (params.q && params.q.trim() !== "") {
            searchParams.append("q", params.q.trim())
        }
        if (params.tag && params.tag.trim() !== "") {
            searchParams.append("tag", params.tag.trim())
        }
        if (params.artist && params.artist.trim() !== "") {
            searchParams.append("artist", params.artist.trim())
        }

        const response = await apiRequest(`/api/products?${searchParams.toString()}`, {
            method: "GET",
        })

        const apiResponse: ApiResponse<ProductListResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "상품을 가져오는데 실패했습니다.")
        }

        return apiResponse.data
    },

    getProduct: async (productId: number): Promise<ProductSummary> => {
        const response = await apiRequest(`/api/products/${productId}`, {
            method: "GET",
        })

        const apiResponse: ApiResponse<ProductSummary> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "상품을 가져오는데 실패했습니다.")
        }

        return apiResponse.data
    },

    createImagePresignedUrl: async (file: File): Promise<PresignedUploadResponse> => {
        const response = await apiRequest("/api/products/images", {
            method: "POST",
            body: JSON.stringify({
                fileName: file.name,
                contentType: file.type || "application/octet-stream",
            }),
        })

        const apiResponse: ApiResponse<PresignedUploadResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "이미지 업로드 URL을 발급하지 못했습니다.")
        }

        return apiResponse.data
    },

    uploadImage: async (file: File, uploadUrl: string) => {
        const response = await fetch(uploadUrl, {
            method: "PUT",
            headers: {
                "Content-Type": file.type || "application/octet-stream",
            },
            body: file,
        })

        if (!response.ok) {
            throw new Error("이미지 업로드에 실패했습니다.")
        }
    },

    createProduct: async (request: ProductCreateRequest): Promise<ProductCreateResponse> => {
        const response = await apiRequest("/api/products", {
            method: "POST",
            body: JSON.stringify(request),
        })

        const apiResponse: ApiResponse<ProductCreateResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "상품 등록에 실패했습니다.")
        }

        return apiResponse.data
    },
}

// 장바구니 API
// cartId=0은 "구매자의 현재 활성 장바구니"를 의미하는 sentinel이다.
// 조회/추가 모두 0으로 호출하면 백엔드가 활성 장바구니를 찾아준다.
const CURRENT_CART = 0

export const cartAPI = {
    getCart: async (buyerId: number): Promise<CartResponse> => {
        const response = await apiRequest(`/api/buyers/${buyerId}/carts/${CURRENT_CART}`, {
            method: "GET",
        })

        const apiResponse: ApiResponse<CartResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "장바구니를 가져오는데 실패했습니다.")
        }

        return apiResponse.data
    },

    addProduct: async (buyerId: number, productId: number): Promise<CartResponse> => {
        const response = await apiRequest(`/api/buyers/${buyerId}/carts/${CURRENT_CART}`, {
            method: "POST",
            body: JSON.stringify({ productId }),
        })

        const apiResponse: ApiResponse<CartResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "장바구니에 담지 못했습니다.")
        }

        return apiResponse.data
    },

    removeProduct: async (
        buyerId: number,
        cartId: number,
        productId: number
    ): Promise<CartResponse> => {
        const response = await apiRequest(
            `/api/buyers/${buyerId}/carts/${cartId}/products/${productId}`,
            { method: "DELETE" }
        )

        const apiResponse: ApiResponse<CartResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "상품을 삭제하지 못했습니다.")
        }

        return apiResponse.data
    },

    clearCart: async (buyerId: number, cartId: number): Promise<CartResponse> => {
        const response = await apiRequest(`/api/buyers/${buyerId}/carts/${cartId}`, {
            method: "DELETE",
        })

        const apiResponse: ApiResponse<CartResponse> = await response.json()
        if (!isApiSuccessful(apiResponse)) {
            throw new Error(apiResponse.header.message || "장바구니를 비우지 못했습니다.")
        }

        return apiResponse.data
    },
}


type Method = "POST" | "DELETE";
async function call(method: Method, postId: number, userId?: string) {
    const res = await apiRequest(`/api/back/likes/${postId}`, {
        method: method
    })
    // const res = await fetch(`/api/back/likes/${postId}`, {
    //     method,
    //     headers: {
    //         "Content-Type": "application/json",
    //         ...(userId ? { userId } : {}), // 선택 헤더
    //     },
    // });

    if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(msg || `Like API ${method} failed (${res.status})`);
    }

    if (res.headers.get("content-type")?.includes("application/json")) {
        return (await res.json()) as ApiResponse<null | void>;
    }

    const fallback: ApiResponse<null> = {
        header: { successful: true, message: "OK", resultCode: res.status },
        data: null,
    };
    return fallback;
}

export const likeAPI = {
    addLike(postId: number, userId?: string) {
        return call("POST", postId, userId);
    },

    deleteLike(postId: number, userId?: string) {
        return call("DELETE", postId, userId);
    },
}


export type GetCommentsApiResponse = ApiResponse<GetCommentResponse[]>
export const commentAPI = {
    async getAllFromPost(
        postId: number,
        userId?: string
    ): Promise<GetCommentsApiResponse> {

        const res = await apiRequest(`/api/back/comments/${postId}`, {
            method: "GET"
        })
        // const res = await fetch(`/api/back/comments/${postId}`, {
        //     method: "GET",
        //     headers: {
        //         Accept: "application/json",
        //         ...(userId ? { userId } : {}),
        //     },
        //     cache: "no-store", // 최신 댓글 보장 (필요시 제거)
        // })

        if (!res.ok) {
            const msg = await res.text().catch(() => "")
            throw new Error(msg || `Comments GET failed (${res.status})`)
        }

        return (await res.json()) as GetCommentsApiResponse
    },
    /**
     * 댓글 저장
     * - POST /api/back/comments
     * - 헤더: userId (선택)
     */
    async saveComment(
        request: PostCommentRequest,
        userId?: string
    ): Promise<ApiResponse<void>> {
        const res = await apiRequest(`/api/back/comments`, {
            method: "POST",
            body: JSON.stringify(request),
        })

        if (!res.ok) {
            const msg = await res.text().catch(() => "")
            throw new Error(msg || `Comments POST failed (${res.status})`)
        }
        return (await res.json()) as ApiResponse<void>
    },

    /**
     * 댓글 삭제
     * - DELETE /api/back/comments/{commentId}
     * - 헤더: userId (선택)
     */
    async deleteComment(
        commentId: number,
        userId?: string
    ): Promise<ApiResponse<void>> {
        const res = await apiRequest(`/api/back/comments/${commentId}`, {
            method: "DELETE"
        })

        if (!res.ok) {
            const msg = await res.text().catch(() => "")
            throw new Error(msg || `Comments DELETE failed (${res.status})`)
        }
        return (await res.json()) as ApiResponse<void>
    },
}
