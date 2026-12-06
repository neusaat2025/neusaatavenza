package com.neusaat.avenza

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import es.antonborri.home_widget.HomeWidgetBackgroundIntent
import es.antonborri.home_widget.HomeWidgetLaunchIntent
import es.antonborri.home_widget.HomeWidgetPlugin

/**
 * Renders the 2x1 and 2x2 home-screen widgets. The Flutter side writes
 * `visits_today`, `streak`, and `next_doctor` to SharedPreferences via the
 * `home_widget` package; this provider reads them on each update.
 */
class HomeWidget : AppWidgetProvider() {
    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        appWidgetIds.forEach { id ->
            val views = RemoteViews(context.packageName, R.layout.home_widget_layout).apply {
                val prefs = HomeWidgetPlugin.getData(context)
                val visits = prefs.getInt("visits_today", 0)
                val streak = prefs.getInt("streak", 0)
                val nextDoctor = prefs.getString("next_doctor", "No visits planned")

                setTextViewText(R.id.widget_visits, "$visits visits today")
                setTextViewText(R.id.widget_streak, "🔥 $streak day streak")
                setTextViewText(R.id.widget_next, nextDoctor)

                val launchIntent = HomeWidgetLaunchIntent.getActivity(
                    context,
                    MainActivity::class.java,
                    android.net.Uri.parse("pharmarep://planner")
                )
                setOnClickPendingIntent(R.id.widget_root, launchIntent)
            }
            appWidgetManager.updateAppWidget(id, views)
        }
    }
}
