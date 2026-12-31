package com.rakazo.phoneprojection

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RakazoPhoneProjectionModule : Module() {
  private var registered: Context? = null
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (isOrderedBroadcast) resultCode = 19873
    }
  }

  private fun stop() {
    registered?.unregisterReceiver(receiver)
    registered = null
  }

  override fun definition() = ModuleDefinition {
    Name("RakazoPhoneProjection")
    Function("start") {
      val context = requireNotNull(appContext.reactContext).applicationContext
      if (registered == null) {
        ContextCompat.registerReceiver(context, receiver,
          IntentFilter("com.rakazo.phone.CHECK_PROJECTION"), Manifest.permission.DUMP,
          null, ContextCompat.RECEIVER_EXPORTED)
        registered = context
      }
    }
    Function("stop") { stop() }
    OnDestroy { stop() }
  }
}
