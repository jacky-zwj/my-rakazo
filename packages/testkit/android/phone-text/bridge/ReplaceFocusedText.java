package app.rakazo.test.phonebridge;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.text.TextUtils;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

public class ReplaceFocusedText extends Instrumentation {
    private static final String TEST_APP = "app.rakazo.test.phonefixture";
    private static final int MAX_TEXT_LENGTH = 4096;
    private static final int READ_MS = 500;
    private Bundle options;
    private String stage = "input";

    @Override
    public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        options = arguments;
        start();
    }

    @Override
    public void onStart() {
        String status = "not_applied";
        boolean dispatched = false;
        try {
            String text = readInput(options.getString("request"));
            stage = "automation";
            UiAutomation automation = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityNodeInfo field = focusedEditor(automation);
            if (field != null) {
                Bundle input = new Bundle();
                input.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
                dispatched = true;
                boolean accepted = field.performAction(AccessibilityAction.ACTION_SET_TEXT.getId(), input);
                status = accepted && confirm(automation, field, text) ? "verified" : "uncertain";
            }
        } catch (IOException | RuntimeException ex) {
            status = dispatched ? "uncertain" : "not_applied";
        }
        Bundle result = new Bundle();
        result.putString("rakazo.result", status);
        result.putString("rakazo.stage", stage);
        finish(Activity.RESULT_OK, result);
    }

    private String readInput(String request) throws IOException {
        if (request == null || !request.matches("[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}")) {
            throw new IOException("Invalid request identifier");
        }
        File pipe = new File(getTargetContext().getFilesDir(), "input-" + request);
        try {
            if (!OsConstants.S_ISFIFO(Os.lstat(pipe.getPath()).st_mode)) {
                throw new IOException("Expected a private input pipe");
            }
        } catch (ErrnoException ex) {
            throw new IOException("Input pipe unavailable", ex);
        }
        try (InputStreamReader stream = new InputStreamReader(
                new FileInputStream(pipe), StandardCharsets.UTF_8.newDecoder())) {
            if (!pipe.delete()) throw new IOException("Could not unlink input pipe");
            StringBuilder text = new StringBuilder();
            char[] chunk = new char[512];
            for (int count; (count = stream.read(chunk)) != -1;) {
                if (text.length() + count > MAX_TEXT_LENGTH) throw new IOException("Input too long");
                text.append(chunk, 0, count);
            }
            return text.toString();
        }
    }

    private AccessibilityNodeInfo focusedEditor(UiAutomation automation) {
        if (automation == null) return null;
        long deadline = SystemClock.uptimeMillis() + READ_MS;
        do {
            AccessibilityNodeInfo root = automation.getRootInActiveWindow();
            if (root != null) return editableInput(root);
            stage = "window_unavailable";
            SystemClock.sleep(40);
        } while (SystemClock.uptimeMillis() < deadline);
        return null;
    }

    private AccessibilityNodeInfo editableInput(AccessibilityNodeInfo root) {
        stage = "active_window";
        // The test bridge can edit only the companion fixture.
        if (!TextUtils.equals(root.getPackageName(), TEST_APP)) return null;
        stage = "focused_field";
        AccessibilityNodeInfo field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (field == null || !field.refresh()
                || field.getWindowId() != root.getWindowId()
                || !TextUtils.equals(field.getPackageName(), TEST_APP)
                || !field.isVisibleToUser() || !field.isFocused() || !field.isEnabled()) {
            return null;
        }
        stage = "editable_field";
        if (!field.isEditable() || !field.getActionList().contains(AccessibilityAction.ACTION_SET_TEXT))
            return null;
        stage = "protected_field";
        if (field.isPassword() || (Build.VERSION.SDK_INT >= 34 && field.isAccessibilityDataSensitive()))
            return null;
        stage = "editable_focus";
        return field;
    }

    private boolean confirm(UiAutomation automation, AccessibilityNodeInfo original, String expected) {
        long deadline = SystemClock.uptimeMillis() + READ_MS;
        do {
            AccessibilityNodeInfo root = automation.getRootInActiveWindow();
            AccessibilityNodeInfo field = root == null ? null : editableInput(root);
            if (!original.equals(field)) return false;
            CharSequence actual = field.isShowingHintText() ? "" : field.getText();
            if (TextUtils.equals(actual == null ? "" : actual, expected)) return true;
            SystemClock.sleep(40);
        } while (SystemClock.uptimeMillis() < deadline);
        return false;
    }
}
