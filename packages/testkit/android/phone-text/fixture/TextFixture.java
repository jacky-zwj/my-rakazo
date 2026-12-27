package app.rakazo.test.phonefixture;

import android.app.Activity;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;

public class TextFixture extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);

        EditText notes = editor("Notes", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        notes.setMinLines(3);
        notes.setText("Original notes");
        form.addView(notes);

        EditText limited = editor("Short field", InputType.TYPE_CLASS_TEXT);
        limited.setFilters(new InputFilter[] { new InputFilter.LengthFilter(4) });
        form.addView(limited);

        EditText password = editor("Password", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        form.addView(password);

        Button readOnly = new Button(this);
        readOnly.setText("Read only");
        readOnly.setFocusableInTouchMode(true);
        form.addView(readOnly);

        setContentView(form);
        String field = getIntent().getStringExtra("focus");
        View focused = notes;
        if ("limited".equals(field)) focused = limited;
        if ("password".equals(field)) focused = password;
        if ("button".equals(field)) focused = readOnly;
        focused.requestFocus();
    }

    private EditText editor(String hint, int inputType) {
        EditText editor = new EditText(this);
        editor.setInputType(inputType);
        editor.setCursorVisible(false);
        editor.setShowSoftInputOnFocus(false);
        editor.setHint(hint);
        return editor;
    }
}
