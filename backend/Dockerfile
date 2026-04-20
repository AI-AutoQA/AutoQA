# ── Build stage ──────────────────────────────
FROM eclipse-temurin:17-jdk-alpine AS builder
WORKDIR /app

COPY gradlew settings.gradle build.gradle ./
COPY gradle ./gradle
RUN chmod +x gradlew && ./gradlew dependencies --no-daemon -q

COPY src ./src
RUN ./gradlew bootJar --no-daemon -q

# ── Runtime stage ─────────────────────────────
FROM eclipse-temurin:17-jre-alpine
WORKDIR /app

RUN addgroup -S autoqa && adduser -S autoqa -G autoqa
COPY --from=builder /app/build/libs/*.jar app.jar
RUN chown autoqa:autoqa app.jar

USER autoqa
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]
