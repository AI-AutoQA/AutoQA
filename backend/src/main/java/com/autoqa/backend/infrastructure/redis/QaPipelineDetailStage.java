package com.autoqa.backend.infrastructure.redis;

public final class QaPipelineDetailStage {

    public static final String PAGE_ANALYSIS_REQUESTED   = "PAGE_ANALYSIS_REQUESTED";
    public static final String ANALYSIS_SERVER_STARTING  = "ANALYSIS_SERVER_STARTING";
    public static final String SITE_ANALYZING            = "SITE_ANALYZING";
    public static final String ANALYSIS_RESULT_CHECKING  = "ANALYSIS_RESULT_CHECKING";
    public static final String AI_SERVER_REQUESTED       = "AI_SERVER_REQUESTED";
    public static final String AI_SERVER_STARTING        = "AI_SERVER_STARTING";
    public static final String AI_SERVER_LOADING         = "AI_SERVER_LOADING";
    public static final String SCENARIO_GENERATING       = "SCENARIO_GENERATING";
    public static final String VALIDATING_AND_PREPARING  = "VALIDATING_AND_PREPARING";
    public static final String EXECUTE_REQUESTED         = "EXECUTE_REQUESTED";
    public static final String EXECUTE_SERVER_STARTING   = "EXECUTE_SERVER_STARTING";
    public static final String EXECUTING                 = "EXECUTING";
    public static final String FAILED                    = "FAILED";

    private QaPipelineDetailStage() {
    }

    public static String defaultMessage(String detailStage) {
        return switch (detailStage) {
            case PAGE_ANALYSIS_REQUESTED  -> "분석 서버 호출 대기";
            case ANALYSIS_SERVER_STARTING -> "분석 서버 실행 중";
            case SITE_ANALYZING           -> "사이트 분석 중";
            case ANALYSIS_RESULT_CHECKING -> "분석 결과 확인 중";
            case AI_SERVER_REQUESTED      -> "AI 서버 호출 대기";
            case AI_SERVER_STARTING       -> "AI 서버 실행 중";
            case AI_SERVER_LOADING        -> "AI 입력 로딩 중";
            case SCENARIO_GENERATING      -> "시나리오 생성 중";
            case VALIDATING_AND_PREPARING -> "검증 및 준비";
            case EXECUTE_REQUESTED        -> "실행 서버 호출 대기";
            case EXECUTE_SERVER_STARTING  -> "실행 서버 실행 중";
            case EXECUTING                -> "실행 중";
            case FAILED                   -> "실패";
            default                       -> detailStage;
        };
    }

    public static int order(String detailStage) {
        return switch (detailStage) {
            case PAGE_ANALYSIS_REQUESTED  -> 5;
            case ANALYSIS_SERVER_STARTING -> 10;
            case SITE_ANALYZING           -> 20;
            case ANALYSIS_RESULT_CHECKING -> 30;
            case AI_SERVER_REQUESTED      -> 35;
            case AI_SERVER_STARTING       -> 40;
            case AI_SERVER_LOADING        -> 45;
            case SCENARIO_GENERATING      -> 50;
            case VALIDATING_AND_PREPARING -> 60;
            case EXECUTE_REQUESTED        -> 65;
            case EXECUTE_SERVER_STARTING  -> 70;
            case EXECUTING                -> 80;
            case FAILED                   -> 900;
            default                       -> 0;
        };
    }

    public static String topicSuffix(String detailStage) {
        return switch (detailStage) {
            case PAGE_ANALYSIS_REQUESTED, ANALYSIS_SERVER_STARTING,
                 SITE_ANALYZING, ANALYSIS_RESULT_CHECKING        -> "page-discover";
            case AI_SERVER_REQUESTED, AI_SERVER_STARTING,
                 AI_SERVER_LOADING, SCENARIO_GENERATING,
                 VALIDATING_AND_PREPARING                        -> "scenario-generate";
            case EXECUTE_REQUESTED, EXECUTE_SERVER_STARTING,
                 EXECUTING                                       -> "execute";
            // FAILED 는 호출자가 detailOrder 로 직전 단계의 suffix 를 결정한다.
            default                                              -> null;
        };
    }

    public static String suffixFromOrder(Integer detailOrder) {
        if (detailOrder == null || detailOrder == 0) return "execute";
        if (detailOrder < 35) return "page-discover";
        if (detailOrder < 65) return "scenario-generate";
        return "execute";
    }

    public static String fromAiEvent(String channelSuffix, String eventType, String aiStage) {
        if ("page-discover".equals(channelSuffix)) {
            if ("PAGE_ANALYSIS_STARTED".equals(eventType)) return ANALYSIS_SERVER_STARTING;
            if ("PAGE_ANALYSIS_DONE".equals(eventType))    return ANALYSIS_RESULT_CHECKING;
            if ("PAGE_ANALYSIS_FAILED".equals(eventType))  return FAILED;
        }
        if ("scenario-generate".equals(channelSuffix)) {
            if ("SCENARIO_GENERATE_STARTED".equals(eventType)) return AI_SERVER_REQUESTED;
            if ("SCENARIO_GENERATE_DONE".equals(eventType))    return VALIDATING_AND_PREPARING;
            if ("SCENARIO_GENERATE_FAILED".equals(eventType))  return FAILED;
            if ("SCENARIO_GENERATE_PROCESSING".equals(eventType)) {
                if ("RECEIVED".equals(aiStage))           return AI_SERVER_STARTING;
                if ("DOWNLOADING_INPUT".equals(aiStage))  return AI_SERVER_LOADING;
                if ("INFERENCING".equals(aiStage))        return SCENARIO_GENERATING;
                if ("UPLOADING_RESULT".equals(aiStage)
                        || "SKIPPED".equals(aiStage))     return VALIDATING_AND_PREPARING;
            }
        }
        if ("execute".equals(channelSuffix)) {
            if ("EXECUTE_STARTED".equals(eventType))    return EXECUTE_REQUESTED;
            if ("QA_EXECUTE_DONE".equals(eventType))    return EXECUTING;
            if ("QA_EXECUTE_FAILED".equals(eventType))  return FAILED;
        }
        return null;
    }

    public static String fromPlaywrightEvent(String eventType, String stage) {
        if (eventType == null) return null;
        boolean analysis = "analysis".equalsIgnoreCase(stage);
        boolean execute  = "execute".equalsIgnoreCase(stage);

        if ("PLAYWRIGHT_JOB_STARTED".equals(eventType)) {
            if (analysis) return ANALYSIS_SERVER_STARTING;
            if (execute)  return EXECUTE_SERVER_STARTING;
        }
        if ("ANALYSIS_STARTED".equals(eventType) || "ANALYSIS_PAGE_COMPLETED".equals(eventType)) {
            return SITE_ANALYZING;
        }
        if ("ANALYSIS_ARTIFACTS_READY".equals(eventType)
                || ("PLAYWRIGHT_JOB_COMPLETED".equals(eventType) && analysis)) {
            return ANALYSIS_RESULT_CHECKING;
        }
        if ("EXECUTION_REQUESTED".equals(eventType)) return EXECUTE_SERVER_STARTING;
        if (eventType.startsWith("EXECUTION_")
                || ("PLAYWRIGHT_JOB_COMPLETED".equals(eventType) && execute)) {
            return EXECUTING;
        }
        if ("PLAYWRIGHT_JOB_FAILED".equals(eventType)) return FAILED;
        return null;
    }

    public static String detailSourceForChannelSuffix(String channelSuffix) {
        if ("scenario-generate".equals(channelSuffix)) return "ai";
        if ("execute".equals(channelSuffix))           return "backend-execute";
        return "backend";
    }
}
