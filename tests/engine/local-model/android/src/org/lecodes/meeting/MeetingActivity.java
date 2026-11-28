package org.lecodes.meeting;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MeetingActivity extends Activity {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView status;
    private boolean opening;
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            status.setText(MeetingService.status);
            String url = MeetingService.address;
            if (opening && url != null) {
                opening = false;
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } else {
                handler.postDelayed(this, 500);
            }
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = Math.round(18 * getResources().getDisplayMetrics().density);
        layout.setPadding(pad, pad, pad, pad);
        layout.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(pad + insets.getSystemWindowInsetLeft(), pad + insets.getSystemWindowInsetTop(),
                pad + insets.getSystemWindowInsetRight(), pad + insets.getSystemWindowInsetBottom());
            return insets;
        });
        status = new TextView(this);
        layout.addView(status);
        Button open = new Button(this);
        open.setText("Открыть диктофон");
        open.setOnClickListener(v -> {
            opening = true;
            startForegroundService(new Intent(this, MeetingService.class));
            handler.removeCallbacks(refresh);
            refresh.run();
        });
        layout.addView(open);
        Button stop = new Button(this);
        stop.setText("Завершить работу модели");
        stop.setOnClickListener(v -> {
            opening = false;
            stopService(new Intent(this, MeetingService.class));
        });
        layout.addView(stop);
        setContentView(layout);
    }

    @Override protected void onResume() {
        super.onResume();
        handler.removeCallbacks(refresh);
        refresh.run();
    }

    @Override protected void onPause() {
        handler.removeCallbacks(refresh);
        super.onPause();
    }
}
