import process from "process";
import {
  Animated,
  createAnimatedValue,
  createMotion,
  Easing,
  effect,
  LayoutAnimation,
  reduceMotion,
  View,
  type Motion,
  type ViewRef,
  type ViewStyle,
} from "nsh";

const easeSnappy: [number, number, number, number] = [0.2, 0, 0, 1];

export function colorTransition(ms = 130): ViewStyle {
  if (reduceMotion()) {
    return {};
  }

  return {
    transitionProperty: "background-color, border-color, color",
    transitionDuration: ms,
    transitionTimingFunction: "ease-out",
  };
}

export function pressTransition(): ViewStyle {
  if (reduceMotion()) {
    return {};
  }

  return {
    transitionProperty: "background-color, border-color, transform, opacity",
    transitionDuration: 120,
    transitionTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
  };
}

export function transformTransition(ms = 170): ViewStyle {
  if (reduceMotion()) {
    return {};
  }

  return {
    transitionProperty: "transform, opacity",
    transitionDuration: ms,
    transitionTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
  };
}

export function springTransform(): ViewStyle {
  if (reduceMotion()) {
    return {};
  }

  return {
    transitionProperty: "transform",
    transitionTimingFunction: "spring(440, 34)",
  };
}

export function backdropMotion(): Motion {
  return createMotion({
    enter: {
      duration: 160,
      easing: "easeOut",
      keyframes: { opacity: [0, 1] },
    },
  });
}

export function dialogBackdrop(backgroundColor = "#0b122060"): ViewStyle {
  return { backgroundColor, ...backdropMotion().style };
}

export function dialogMotion(): Motion {
  return createMotion({
    enter: {
      duration: 190,
      easing: easeSnappy,
      // Repeatedly scaling text-heavy dialogs still grows memory on GTK 4.24
      // (re-verified on NSH 0.11.1: +4.0 MiB vs +1.6 MiB over 400 cycles).
      // Omit the scale channel on Linux while keeping full `.style` binding.
      keyframes:
        process.platform === "linux"
          ? { opacity: [0, 1], translateY: [6, 0] }
          : { opacity: [0, 1], scale: [0.96, 1], translateY: [6, 0] },
    },
  });
}

export function panelMotion(): Motion {
  return createMotion({
    enter: {
      duration: 190,
      easing: easeSnappy,
      keyframes: {
        opacity: [0, 1],
        translateX: [16, 0],
      },
    },
  });
}

export function bannerMotion(): Motion {
  return createMotion({
    enter: {
      duration: 150,
      easing: easeSnappy,
      keyframes: {
        opacity: [0, 1],
        translateY: [-6, 0],
      },
    },
  });
}

export function popoverMotion(): Motion {
  return createMotion({
    enter: {
      duration: 150,
      easing: easeSnappy,
      keyframes: {
        opacity: [0, 1],
        ...(process.platform === "linux" ? {} : { scale: [0.96, 1] }),
        translateY: [-4, 0],
      },
    },
  });
}

export function hoverBarMotion(): Motion {
  return createMotion({
    enter: {
      duration: 110,
      easing: "easeOut",
      keyframes: {
        opacity: [0, 1],
        translateY: [3, 0],
      },
    },
  });
}

export function cardEnterMotion(delay = 0): Motion {
  return createMotion({
    enter: {
      duration: 240,
      delay,
      easing: easeSnappy,
      keyframes: {
        opacity: [0, 1],
        translateY: [10, 0],
      },
    },
  });
}

export function playShake(motion: Motion) {
  void motion.play({
    duration: 320,
    easing: "easeOut",
    keyframes: { translateX: [0, -6, 6, -4, 4, -2, 0] },
  });
}

export function playPop(motion: Motion) {
  void motion.play({
    duration: 240,
    easing: Easing.out(Easing.back(1.8)),
    keyframes: { scale: [0.82, 1.12, 1] },
  });
}

export function animateLayout(target?: ViewRef | null) {
  if (reduceMotion()) {
    return;
  }

  if (target) {
    target.animateLayout({ type: "bezier", bezier: easeSnappy, duration: 180 });
    return;
  }

  LayoutAnimation.configureNext({
    duration: 180,
    create: { type: "easeOut", property: "opacity" },
    update: { type: "bezier", bezier: easeSnappy },
    delete: { type: "easeIn", property: "opacity" },
  });
}

export function TypingDots(p: { color: string }) {
  const dots = [0, 1, 2].map(() => createAnimatedValue(0));

  effect(() => {
    if (reduceMotion()) {
      return;
    }

    const loop = Animated.stagger(
      140,
      dots.map((d) =>
        Animated.loop(
          Animated.sequence([
            Animated.timing(d, {
              toValue: 1,
              duration: 260,
              easing: Easing.out(Easing.quad),
              frameRate: 30,
            }),

            Animated.timing(d, {
              toValue: 0,
              duration: 320,
              easing: Easing.in(Easing.quad),
              frameRate: 30,
            }),

            Animated.delay(220),
          ]),
        ),
      ),
    );

    void loop.start();

    return () => loop.stop();
  });

  return (
    <View
      style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 14, flexShrink: 0 }}
    >
      {dots.map((d) => (
        <View
          style={{
            width: 4,
            height: 4,
            borderRadius: 2,
            backgroundColor: p.color,
            opacity: reduceMotion()
              ? 0.7
              : d.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
            translate: reduceMotion()
              ? 0
              : [0, d.interpolate({ inputRange: [0, 1], outputRange: [0, -3] })],
          }}
        />
      ))}
    </View>
  );
}

export function PulseDot(p: { color: string; size?: number; active?: boolean }) {
  const size = () => p.size ?? 7;

  return (
    <View
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        backgroundColor: p.color,
        flexShrink: 0,
        ...(p.active && !reduceMotion()
          ? {
              animationName: "pulse",
              animationDuration: 1400,
              animationIterationCount: "infinite",
              animationFrameRate: 30,
            }
          : {}),
      }}
    />
  );
}

export function Spinner(p: { size?: number; color: string; trackColor: string }) {
  const size = () => p.size ?? 14;

  return (
    <View
      style={{
        width: size(),
        height: size(),
        borderRadius: size() / 2,
        borderWidth: 2,
        borderColor: p.trackColor,
        borderTopColor: p.color,
        flexShrink: 0,
        ...(reduceMotion()
          ? {}
          : {
              animationName: "spin",
              animationDuration: 850,
              animationTimingFunction: "linear",
              animationIterationCount: "infinite",
              animationFrameRate: 30,
            }),
      }}
    />
  );
}

export function ShimmerBox(p: { style: ViewStyle }) {
  return (
    <View
      style={{
        ...p.style,
        ...(reduceMotion()
          ? {}
          : {
              animationName: "pulse",
              animationDuration: 1350,
              animationIterationCount: "infinite",
              animationFrameRate: 30,
            }),
      }}
    />
  );
}
