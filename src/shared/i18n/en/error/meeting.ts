export const messages = {
  "error.meeting.alreadyStarted": "That Meeting has started already.",
  "error.meeting.audioGone": "The Meeting’s audio is no longer on this computer.",
  "error.meeting.audioGoneBefore": "This part of the Meeting’s audio was deleted.",
  "error.meeting.audioNotDeleted":
    "Some of this meeting’s audio couldn’t be deleted. IncarnaMind tries again in a minute.",
  "error.meeting.audioStretch": "A stretch of audio runs from one time to a later one.",
  "error.meeting.briefChanged":
    "This meeting or its sources changed. Open the meeting brief again.",
  "error.meeting.briefIncomplete":
    "The model could not prepare three questions. Try preparing the brief again.",
  "error.meeting.briefTooLong":
    "The meeting sources are too long for this model. Choose a model with a larger context window for this note.",
  "error.meeting.callHelpAgentConsent":
    "Your AI can’t answer because its agreement was taken back. Allow it in Settings › Privacy, or choose another in Meetings settings.",
  "error.meeting.callHelpAgentDenied":
    "Share the meeting folder with your selected AI or choose another in Meetings settings.",
  "error.meeting.callHelpAgentFailed":
    "The selected AI could not answer. Try again from Call Help.",
  "error.meeting.callHelpAgentRetry": "Ask again from Call Help while the meeting is open.",
  "error.meeting.callHelpQuestionTooLong": "Shorten the question and ask again.",
  "error.meeting.candidateReviewFailed":
    "Your AI couldn’t check the transcript. Try again to request a new check.",
  "error.meeting.candidateReviewIncomplete":
    "The AI returned an incomplete quote list. Try again to request a new check.",
  "error.meeting.candidateReviewTooLong":
    "The transcript is too long for this AI to check in one request.",
  "error.meeting.cantDiscard": "Only a Meeting that hasn’t started can be discarded.",
  "error.meeting.codexSummaryTooLong":
    "This update is over your Codex’s 4,000-byte limit: update Codex, then try again.",
  "error.meeting.fillUndo": "The fill-in can only be taken back or put back.",
  "error.meeting.helpButton": "This meeting doesn’t have that kind of help.",
  "error.meeting.joinMoved": "The meeting has moved since, so this can’t be undone.",
  "error.meeting.keepAudioChoice": "Say whether to keep this meeting’s audio.",
  "error.meeting.memoHelp": "A voice memo has no call help.",
  "error.meeting.microphone": "The microphone can only be paused or resumed.",
  "error.meeting.noAudioToKeep": "This meeting has no audio to keep.",
  "error.meeting.noSharedScreen": "This copy of IncarnaMind can’t read a shared screen.",
  "error.meeting.noWindow": "Choose the window to read.",
  "error.meeting.notBeingRecorded": "That Meeting isn’t being recorded.",
  "error.meeting.notFound": "That Meeting doesn’t exist or has been discarded.",
  "error.meeting.notPaused": "That Meeting isn’t paused.",
  "error.meeting.notRecording": "That Meeting isn’t recording.",
  "error.meeting.otherRecording": "Another Meeting is being recorded. Stop it first.",
  "error.meeting.purgeFailed":
    "Deleted, but a meeting’s recording is still on this computer. IncarnaMind tries again next start.",
  "error.meeting.questionEmpty": "Type a question to ask about the call.",
  "error.meeting.quickNoteEmpty": "Type something to add to notes.",
  "error.meeting.quickNoteTime": "That isn’t a time in the meeting.",
  "error.meeting.recordingPath": "Choose where to save the recording.",
  "error.meeting.recordingTooLong": "This recording is too long for one file: over 37 hours.",
  "error.meeting.resumeAudioNotDeleted":
    "Recording can’t resume until the earlier audio is deleted. Try again in a minute.",
  "error.meeting.resumeMemo":
    "A voice memo can’t record more once it has stopped. Record a new one.",
  "error.meeting.resumeTranscriptElsewhere":
    "Recording can’t resume: this Transcript is saved outside the data folder. Record a new meeting.",
  "error.meeting.resumeTranscriptUnreadable":
    "Recording can’t resume: it would lose lines already in this meeting’s Transcript.",
  "error.meeting.reviewCancelled": "The speaker review was canceled.",
  "error.meeting.reviewCap": "This review would go over your monthly cap.",
  "error.meeting.reviewChanged":
    "The transcript changed. Open the review again to check the current speakers.",
  "error.meeting.reviewCleanup":
    "Soniox hasn’t confirmed it deleted the review audio; IncarnaMind will ask again.",
  "error.meeting.reviewConsent": "Confirm the upload and estimated cost to check the speakers.",
  "error.meeting.reviewDuration": "Speaker review supports up to five hours of audio at a time.",
  "error.meeting.reviewFailed":
    "Soniox could not finish the speaker review. Check your connection and Soniox account.",
  "error.meeting.reviewService": "Choose Soniox in Meeting settings to check the speakers.",
  "error.meeting.roomReviewFailed": "Could not run the on-device speaker check. Try again.",
  "error.meeting.roomReviewPeople": "This transcript already has more than four speakers.",
  "error.meeting.roomReviewPlatform": "This computer cannot run the on-device room speaker check.",
  "error.meeting.saveWhileRecording": "Stop the recording to save it.",
  "error.meeting.savingRecording": "This recording is already being saved.",
  "error.meeting.screenNotKept": "That screen from the meeting isn’t kept any more.",
  "error.meeting.summaryCandidateReviewNotReady":
    "You can check quotes when the transcript and summary have finished.",
  "error.meeting.summaryCandidateReviewUnavailable":
    "The transcript or AI access has changed. Check the meeting’s AI settings and try again.",
  "error.meeting.summaryCandidateUnavailable":
    "This quote has changed or is gone. Open the transcript to check the words.",
  "error.meeting.summaryContentChanged": "The summary changed elsewhere. Your draft is still here.",
  "error.meeting.summaryContentInvalid":
    "This edit could not be saved. Try a shorter or simpler summary.",
  "error.meeting.summaryContentUnavailable": "This summary is no longer available to edit.",
  "error.meeting.summaryIncomplete": "The AI did not return a complete meeting summary.",
  "error.meeting.summaryItemChanged": "This item changed. Review the latest version and try again.",
  "error.meeting.summaryItemInvalid": "Enter the item text and choose a valid type and status.",
  "error.meeting.summaryItemUnavailable":
    "You can edit saved decisions and actions after the meeting stops.",
  "error.meeting.summaryUnavailable":
    "Check the selected summary AI and its access to this meeting in Settings.",
  "error.meeting.template": "That isn’t a meeting template. Choose one from the template menu.",
  "error.meeting.templateBusy":
    "Wait for the notes to finish filling in before changing the template.",
} as const satisfies Record<string, string>;
