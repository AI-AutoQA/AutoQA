FROM jenkins/jenkins:lts-jdk17

# CasC 및 파이프라인 필수 플러그인 사전 설치
# casc.yaml의 계정/보안 설정이 최초 기동부터 적용되도록 함
RUN jenkins-plugin-cli --plugins \
    configuration-as-code \
    git \
    workflow-aggregator \
    docker-workflow \
    gitlab-plugin \
    credentials-binding \
    pipeline-stage-view
