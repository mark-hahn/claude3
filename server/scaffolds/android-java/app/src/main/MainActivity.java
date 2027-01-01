package com.hahnca.__PKG__;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.TextView;

public class MainActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    TextView text = new TextView(this);
    text.setText("__NAME__");
    text.setTextSize(24);
    text.setGravity(Gravity.CENTER);
    setContentView(text);
  }
}
