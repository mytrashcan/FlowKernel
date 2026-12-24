package dev.flowkernel;

import static org.assertj.core.api.Assertions.*;

import org.junit.jupiter.api.Test;

class BuildTimeoutsTest {
    @Test
    void validatesTheEntireOperatorPolicy() {
        var policy = new BuildTimeouts("flowkernel=420, web=30,slow-job=1800");
        assertThat(policy.seconds("flowkernel")).isEqualTo(420);
        assertThat(policy.seconds("web")).isEqualTo(30);
        assertThat(policy.seconds("slow-job")).isEqualTo(1800);
        assertThat(policy.seconds("other")).isEqualTo(180);
        for (String invalid :
                new String[] {
                    "a=29",
                    "a=1801",
                    "a=60,a=90",
                    "x=60,",
                    "bad/path=60",
                    "foo",
                    "=60",
                    "foo=90s",
                    "a=-30",
                    "a=999999999999"
                }) {
            assertThatIllegalArgumentException().isThrownBy(() -> new BuildTimeouts(invalid));
        }
    }
}
