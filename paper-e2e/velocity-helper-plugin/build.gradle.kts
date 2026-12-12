plugins {
    alias(libs.plugins.velocityPlugin)
}

repositories {
    mavenCentral()
}

velocityPlugin {
    velocity(libs.platform.velocity)
    jarName = "E2EVelocityHelper-${project.version}"
}
