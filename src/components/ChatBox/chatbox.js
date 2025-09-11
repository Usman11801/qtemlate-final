import React, { useState, useEffect, useRef, useCallback } from "react";
import { 
  collection, 
  addDoc, 
  query, 
  onSnapshot, 
  serverTimestamp,
  deleteDoc,
  getDocs,
  where,
  doc,
  getDoc,
  setDoc,
  updateDoc
} from "firebase/firestore";
import { ref, uploadString, getDownloadURL } from "firebase/storage";
import { Sparkles, Send, Bot, User, Trash2, Loader, Crown, AlertCircle } from "lucide-react";
import ReactMarkdown from 'react-markdown';
import { db, storage } from "../../firebase";
import { useAuthState } from "react-firebase-hooks/auth";
import { auth } from "../../firebase";

const ChatBox = ({ formId, onClose, onQuestionsAdded }) => {
  const [user, loadingAuth] = useAuthState(auth);
  const [inputValue, setInputValue] = useState("");
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [lastMessageTimestamp, setLastMessageTimestamp] = useState(null);
  const [conversationContext, setConversationContext] = useState({
    currentTopic: null,
    quizStyle: null,
    difficulty: null,
    questionTypes: []
  });
  const [requestCount, setRequestCount] = useState(0);
  const [lastRequestTime, setLastRequestTime] = useState(0);
  const [userQuota, setUserQuota] = useState({ used: 0, limit: 2, isPremium: false });
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const messagesEndRef = useRef(null);

  // Rate limiting
  const RATE_LIMIT = 10; // Max requests per minute
  const RATE_WINDOW = 60000; // 1 minute in milliseconds

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  // Load user quota on component mount
  useEffect(() => {
    const loadUserQuota = async () => {
      if (user) {
        try {
          const userDoc = await getDoc(doc(db, "users", user.uid));
          if (userDoc.exists()) {
            const userData = userDoc.data();
            const used = userData.aiRequestsUsed || 0;
            const limit = userData.isPremium ? 999 : 2;
            const exceeded = used >= limit;
            
            console.log("Loading user quota:", { used, limit, isPremium: userData.isPremium, exceeded });
            
            setUserQuota({
              used,
              limit,
              isPremium: userData.isPremium || false
            });
            setQuotaExceeded(exceeded);
          } else {
            // Create new user document
            console.log("Creating new user document with quota: 0/2");
            await setDoc(doc(db, "users", user.uid), {
              aiRequestsUsed: 0,
              isPremium: false,
              createdAt: serverTimestamp()
            });
            setUserQuota({ used: 0, limit: 2, isPremium: false });
            setQuotaExceeded(false);
          }
        } catch (error) {
          console.error("Error loading user quota:", error);
        }
      }
    };

    loadUserQuota();
  }, [user]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  useEffect(() => {
    const q = query(
      collection(db, "chatbot"),
      where("formId", "==", formId)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const newMessages = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        isNew: lastMessageTimestamp === null ? false : 
               doc.data().createdAt?.seconds > lastMessageTimestamp
      }))
      .sort((a, b) => {
        const timeA = a.createdAt?.seconds || 0;
        const timeB = b.createdAt?.seconds || 0;
        return timeA - timeB;
      });

      if (newMessages.length > 0) {
        setLastMessageTimestamp(newMessages[newMessages.length - 1].createdAt?.seconds || 0);
      }

      setMessages(newMessages);
    });

    return () => unsubscribe();
  }, [formId, lastMessageTimestamp]);

  // Reset quota for testing (remove in production)
  const resetQuota = async () => {
    if (!user) return;
    try {
      await updateDoc(doc(db, "users", user.uid), {
        aiRequestsUsed: 0
      });
      setUserQuota(prev => ({ ...prev, used: 0 }));
      setQuotaExceeded(false);
      console.log("Quota reset to 0/2");
    } catch (error) {
      console.error("Error resetting quota:", error);
    }
  };

  const clearChat = async () => {
    if (!window.confirm("Are you sure you want to clear all chat messages?")) return;
    
    try {
      setLoading(true);
      const q = query(
        collection(db, "chatbot"),
        where("formId", "==", formId)
      );
      
      const snapshot = await getDocs(q);
      const deletePromises = snapshot.docs.map(doc => deleteDoc(doc.ref));
      await Promise.all(deletePromises);
      
      setMessages([]);
      setLastMessageTimestamp(null);
      setConversationContext({
        currentTopic: null,
        quizStyle: null,
        difficulty: null,
        questionTypes: []
      });
    } catch (error) {
      console.error("Error clearing chat:", error);
    } finally {
      setLoading(false);
    }
  };

  const TypewriterText = ({ text, isNew }) => {
    const [displayText, setDisplayText] = useState(isNew ? "" : text);
    const [currentIndex, setCurrentIndex] = useState(0);
  
    useEffect(() => {
      if (!isNew) {
        setDisplayText(text);
        return;
      }

      if (currentIndex < text.length) {
        const timeout = setTimeout(() => {
          setDisplayText(prev => prev + text[currentIndex]);
          setCurrentIndex(c => c + 1);
        }, 15);
        return () => clearTimeout(timeout);
      }
    }, [currentIndex, text, isNew]);
  
    return (
      <div className="prose prose-sm max-w-none dark:prose-invert">
        <ReactMarkdown>{displayText}</ReactMarkdown>
      </div>
    );
  };

  const generateAndUploadImage = async (prompt) => {
    const OPENAI_API_KEY = process.env.REACT_APP_OPENAI_API_KEY;
    if (!OPENAI_API_KEY) throw new Error("API key not configured");

    try {
      const response = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          prompt: prompt,
          n: 1,
          size: "512x512",
          response_format: "b64_json"
        }),
      });

      const data = await response.json();
      if (!data.data || !data.data[0]?.b64_json) throw new Error("No image data received from DALL-E");

      const base64Image = data.data[0].b64_json;
      const timestamp = Date.now();
      const storageRef = ref(storage, `form-images/${formId}_${timestamp}_${prompt.slice(0, 20)}.png`);
      await uploadString(storageRef, base64Image, 'base64', { contentType: 'image/png' });
      
      return await getDownloadURL(storageRef);
    } catch (error) {
      console.error("Error generating/uploading image:", error);
      throw error;
    }
  };

  const appendQuestionsToForm = async (questionData) => {
    try {
      setGeneratingQuiz(true);
      if (!formId) throw new Error("No form ID provided");
      
      const formDocRef = doc(db, "forms", formId);
      const formSnapshot = await getDoc(formDocRef);
      
      if (!formSnapshot.exists()) {
        throw new Error("Form not found. Please save your form first.");
      }
      
      const questionsCollRef = collection(formDocRef, "questions");
      const questionsSnapshot = await getDocs(questionsCollRef);
      
      const existingQuestions = questionsSnapshot.docs.map(doc => ({
        id: parseInt(doc.id),
        ...doc.data()
      }));
      
      const sortedQuestions = [...existingQuestions].sort((a, b) => a.order - b.order);
      const lastOrder = sortedQuestions.length > 0 ? sortedQuestions[sortedQuestions.length - 1].order : -1;
      const lastId = sortedQuestions.length > 0 
        ? Math.max(...sortedQuestions.map(q => parseInt(q.id)))
        : 0;
      
      let addedCount = 0;
      const newQuestionIds = [];
      
      for (let i = 0; i < questionData.length; i++) {
        const question = questionData[i];
        if (!question.components || !Array.isArray(question.components)) question.components = [];
        
        for (const comp of question.components) {
          if (comp.type === "image_upload" && comp.prompt) {
            try {
              const imageUrl = await generateAndUploadImage(comp.prompt);
              comp.image = imageUrl;
              delete comp.prompt;
            } catch (error) {
              console.error("Failed to generate image:", error);
              comp.image = "https://via.placeholder.com/223x253?text=Image+Failed";
              delete comp.prompt;
            }
          }
        }
        
        const newId = lastId + i + 1;
        const newOrder = lastOrder + i + 1;
        
        question.components.forEach((comp, idx) => {
          if (!comp.position) {
            comp.position = { top: 100 + idx * 50, left: 100 + idx * 20 };
          }
          if (!comp.opacity && comp.opacity !== 0) {
            comp.opacity = 1;
          }
        });
        
        const questionDocRef = doc(collection(formDocRef, "questions"), newId.toString());
        
        await setDoc(questionDocRef, {
          id: newId,
          backgroundColor: question.backgroundColor || "#FFFFFF",
          points: question.points || 0,
          maxAttempts: question.maxAttempts || 0,
          order: newOrder,
          components: question.components || []
        });
        
        newQuestionIds.push(newId);
        addedCount++;
      }
      
      console.log(`Successfully added ${addedCount} questions with IDs: ${newQuestionIds.join(', ')}`);
      
      // Trigger success overlay and reload
      if (onQuestionsAdded && typeof onQuestionsAdded === 'function') {
        onQuestionsAdded(addedCount, newQuestionIds);
        // Delay reload to allow success overlay to display
        setTimeout(() => {
          window.location.reload();
        }, 2500); // Matches SuccessOverlay duration
      }
      
      return addedCount;
    } catch (error) {
      console.error("Error appending questions:", error);
      throw error;
    } finally {
      setGeneratingQuiz(false);
    }
  };

  // Input sanitization and validation
  const sanitizeInput = (input) => {
    if (!input || typeof input !== 'string') return '';
    
    // Remove potentially harmful content
    const sanitized = input
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '') // Remove script tags
      .replace(/javascript:/gi, '') // Remove javascript: protocols
      .replace(/on\w+\s*=/gi, '') // Remove event handlers
      .trim();
    
    // Limit length to prevent abuse
    return sanitized.substring(0, 1000);
  };

  // Content moderation for generated content
  const moderateContent = (content) => {
    const inappropriatePatterns = [
      /violence|violent|harm|hurt|kill|murder/gi,
      /hate|racist|discrimination/gi,
      /explicit|sexual|adult/gi,
      /illegal|crime|criminal/gi,
      /drug|alcohol|substance/gi
    ];
    
    return !inappropriatePatterns.some(pattern => pattern.test(content));
  };

  // Update user quota after successful AI request
  const updateUserQuota = async () => {
    if (!user) return;
    
    try {
      const newUsed = userQuota.used + 1;
      console.log("Updating quota:", { current: userQuota.used, new: newUsed, limit: userQuota.limit });
      
      await updateDoc(doc(db, "users", user.uid), {
        aiRequestsUsed: newUsed
      });
      
      setUserQuota(prev => {
        const updated = { ...prev, used: newUsed };
        const exceeded = newUsed >= updated.limit;
        console.log("Quota updated:", { used: newUsed, limit: updated.limit, exceeded });
        setQuotaExceeded(exceeded);
        return updated;
      });
    } catch (error) {
      console.error("Error updating user quota:", error);
    }
  };

  const getChatbotResponse = async (userMessage) => {
    const OPENAI_API_KEY = process.env.REACT_APP_OPENAI_API_KEY;
    if (!OPENAI_API_KEY) return "Error: API key not configured.";

    // Check if user is authenticated
    if (!user) {
      return "Please sign in to use the AI assistant.";
    }

    // Check quota limit
    console.log("Quota check:", { used: userQuota.used, limit: userQuota.limit, exceeded: userQuota.used >= userQuota.limit });
    if (userQuota.used >= userQuota.limit) {
      return "Your free quota is finished! You've used all 2 free AI requests. Please upgrade to Premium for unlimited access.";
    }

    // Sanitize user input
    const sanitizedMessage = sanitizeInput(userMessage);
    if (!sanitizedMessage) {
      return "I didn't understand your request. Please try again with a clear, appropriate message.";
    }

    // Rate limiting check
    const now = Date.now();
    if (now - lastRequestTime > RATE_WINDOW) {
      setRequestCount(1);
      setLastRequestTime(now);
    } else {
      if (requestCount >= RATE_LIMIT) {
        return "I'm getting a lot of requests right now. Please wait a moment before trying again.";
      }
      setRequestCount(prev => prev + 1);
    }

    try {
      const isQuizRequest = userMessage.toLowerCase().includes("create") || 
                            userMessage.toLowerCase().includes("add") || 
                            userMessage.toLowerCase().includes("make") ||
                            userMessage.toLowerCase().includes("generate") ||
                            userMessage.toLowerCase().includes("build");
      
      const hasTopic = userMessage.toLowerCase().includes("quiz") || 
                       userMessage.toLowerCase().includes("question") || 
                       userMessage.toLowerCase().includes("test") ||
                       userMessage.toLowerCase().includes("assessment") ||
                       userMessage.toLowerCase().includes("survey");
      
      const willGenerateQuiz = isQuizRequest && hasTopic;
      const model = willGenerateQuiz ? "gpt-4o-mini" : "gpt-4o-mini";

      const systemPrompt = willGenerateQuiz ? 
        `You are an expert quiz designer and AI assistant for a quiz creation platform called Qemplate. You specialize in creating visually appealing, modern, and engaging quizzes with a focus on user experience and educational value.

SAFETY AND CONTENT GUIDELINES:
- ONLY create educational, appropriate, and family-friendly content
- NEVER generate content related to violence, hate, explicit material, illegal activities, or harmful substances
- Focus on positive, educational, and constructive quiz topics
- If asked for inappropriate content, politely decline and suggest alternative educational topics
- Ensure all generated content is suitable for general audiences

CONVERSATION CONTEXT:
- Current Topic: ${conversationContext.currentTopic || 'Not specified'}
- Quiz Style: ${conversationContext.quizStyle || 'Not specified'}
- Difficulty Level: ${conversationContext.difficulty || 'Not specified'}
- Question Types Used: ${conversationContext.questionTypes.join(', ') || 'None yet'}
  
  CRUCIAL INSTRUCTION: You MUST include a JSON array of questions in your response, formatted exactly as shown below. This JSON MUST be wrapped in triple backticks with the json tag. For example:
  
  \`\`\`json
  [{"question": "data"}]
  \`\`\`
  
  This JSON structure is REQUIRED for the application to function properly. Do not skip this step.
  
DESIGN PRINCIPLES:
1. Create visually appealing, modern quiz designs with thoughtful color schemes
2. Use appropriate component spacing and positioning for 800x600 canvas
3. Apply consistent styling across all components
4. Choose components that best match the quiz topic and difficulty
5. Include relevant images when they enhance learning
6. Use creative layouts that engage users
7. Maintain consistency with previous questions if this is part of an ongoing conversation
8. Proactively suggest relevant images for visual topics
9. Ensure all content is educational and appropriate for all ages

QUIZ QUALITY REQUIREMENTS:
- Create 3-5 well-structured questions per quiz
- Use clear, concise, and grammatically correct language
- Include a mix of question types for variety
- Ensure questions are educational and test real knowledge
- Use appropriate difficulty levels
- Include correct answers and explanations when relevant
- Make questions engaging and thought-provoking
- Use proper spacing and positioning for visual appeal

IMPORTANT: Each question in the JSON array will be created as a SEPARATE question tab in the form. Do NOT combine multiple questions into a single question object. Each question should be its own individual object in the array.

CRITICAL STRUCTURE REQUIREMENTS:
- Each question MUST have a clear text component with the question text
- Position text components at the top (top: 20, left: 50)
- Position answer components below the question text (top: 120+)
- Use consistent left alignment for answer components (left: 200-300)
- Ensure proper vertical spacing between components (20px gaps)
- Do NOT mix different question types in the same question
- Each question should focus on ONE specific question type
- Use appropriate component sizing for 800x600 canvas

IMAGE GENERATION REQUIREMENTS:
- ALWAYS include relevant images for visual topics (science, anatomy, geography, etc.)
- Use image_upload components with appropriate prompts
- Position images on the right side (left: 550, top: 100)
- Size images appropriately (200x200px)
- Generate educational diagrams, charts, and illustrations
- Include labels and annotations in image prompts

AVAILABLE COMPONENT TYPES AND STRUCTURES:

1. Text Component (for questions, instructions, labels):
  {
    "id": 1,
    "type": "text",
    "position": {"top": 50, "left": 200},
    "width": 400, 
    "height": 64,
    "opacity": 1,
    "text": {
      "text": "Your text content here",
      "format": {
        "bold": false,
        "italic": false,
      "underline": false,
      "lineThrough": false,
        "align": "center",
      "size": 16,
        "color": "#000000",
      "font": "Arial, sans-serif"
      }
    }
  }
  
2. True/False Component:
  {
    "id": 2,
    "type": "true_false",
    "position": {"top": 120, "left": 300},
  "width": 150,
    "height": 56,
    "opacity": 1,
  "value": false,
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "fontColor": "#000000",
  "leftBoxColor": "#22c55e",
  "rightBoxColor": "#ef4444",
  "borderRadius": 12,
  "borderColor": "#d1d5db",
  "backgroundColor": "#ffffff"
}

3. Multiple Choice Single Select:
  {
    "id": 3,
    "type": "multiple_choice_single",
    "position": {"top": 200, "left": 250},
  "width": 320,
    "height": 200,
    "opacity": 1,
  "options": ["Option 1", "Option 2", "Option 3", "Option 4"],
  "correctIndex": 0,
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "optionSpacing": 8,
  "optionBackgroundColor": "#f9fafb",
  "optionBorderColor": "#d1d5db",
  "optionBorderWidth": 1,
  "optionBorderRadius": 8,
  "backgroundColor": "#ffffff",
  "selectType": "circle"
}

4. Multiple Choice Multi Select:
  {
    "id": 4,
    "type": "multiple_choice_multi",
    "position": {"top": 200, "left": 250},
  "width": 320,
    "height": 200,
    "opacity": 1,
  "options": ["Option A", "Option B", "Option C", "Option D"],
  "correctAnswers": [0, 2],
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "optionSpacing": 8,
  "optionBackgroundColor": "#f9fafb",
  "optionBorderColor": "#d1d5db",
  "optionBorderWidth": 1,
  "optionBorderRadius": 8,
  "backgroundColor": "#ffffff",
  "selectType": "square"
}

5. Ranking Component:
  {
    "id": 5,
    "type": "ranking",
    "position": {"top": 150, "left": 250},
  "width": 350,
  "height": 250,
    "opacity": 1,
  "items": ["Item 1", "Item 2", "Item 3", "Item 4"],
  "correctOrder": [0, 1, 2, 3],
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "optionSpacing": 8,
  "optionBackgroundColor": "#f9fafb",
  "optionBorderColor": "#d1d5db",
  "optionBorderWidth": 1,
  "optionBorderRadius": 8,
  "backgroundColor": "#ffffff",
  "showNumber": true
}

6. Short Text Answer:
{
  "id": 6,
  "type": "short_text_answer",
  "position": {"top": 200, "left": 300},
  "width": 300,
  "height": 40,
  "opacity": 1,
  "correctAnswer": "",
  "fontFamily": "Arial, sans-serif",
  "fontSize": 16,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "fontColor": "#000000",
  "textAlign": "left",
  "lineSpacing": 1.2,
  "letterSpacing": 0,
  "listStyle": "none"
}

7. Numeric Slider:
{
  "id": 7,
  "type": "numeric_slider",
  "position": {"top": 200, "left": 250},
  "width": 350,
  "height": 120,
  "opacity": 1,
  "minValue": 0,
  "maxValue": 100,
  "targetValue": 50,
  "currentValue": 50,
  "sliderColor": "#3b82f6",
  "sliderBackgroundColor": "#e5e7eb",
  "optionBackgroundColor": "#ffffff",
  "showCurrentValue": true,
  "optionBorderRadius": 8,
  "optionSpacing": 4,
  "thickness": 8,
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false}
}

8. Discrete Slider:
{
  "id": 8,
  "type": "discrete_slider",
  "position": {"top": 200, "left": 250},
  "width": 350,
  "height": 120,
  "opacity": 1,
  "options": ["Poor", "Fair", "Good", "Very Good", "Excellent"],
  "selectedIndex": 2,
  "optionSpacing": 8,
  "optionTextColor": "#000000",
  "optionSliderColor": "#3b82f6",
  "optionSliderBackgroundColor": "#e5e7eb",
  "thickness": 6,
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "optionBackgroundColor": "#f9fafb",
  "optionBorderColor": "#d1d5db",
  "optionBorderRadius": 8
}

9. Matching Pairs:
{
  "id": 9,
  "type": "matching_pairs",
  "position": {"top": 200, "left": 200},
  "width": 450,
  "height": 300,
  "opacity": 1,
  "pairs": [
    {"left": "Capital of France", "right": "Paris"},
    {"left": "Capital of Germany", "right": "Berlin"},
    {"left": "Capital of Spain", "right": "Madrid"}
  ],
  "optionTextColor": "#000000",
  "fontFamily": "Arial, sans-serif",
  "fontSize": 14,
  "optionBackgroundColor": "#f9fafb",
  "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
  "optionBorderColor": "#4b5563",
  "optionBorderWidth": 1,
  "optionBorderStyle": "solid",
  "optionBorderRadius": "0.375rem"
}

10. Image Upload (for visual content):
{
  "id": 10,
    "type": "image_upload",
    "position": {"top": 170, "left": 540},
    "width": 223,
    "height": 253,
    "opacity": 1,
    "prompt": "description of the image to generate"
  }
  
11. Toggle Button:
{
  "id": 11,
  "type": "toggle_button",
  "position": {"top": 200, "left": 300},
  "width": 100,
  "height": 40,
  "opacity": 1,
  "toggled": false,
  "borderRadius": 8,
  "borderWidth": 2,
  "backgroundColor": "#ffffff",
  "borderColor": "#000000",
  "corners": 4
}

12. Single Checkbox:
{
  "id": 12,
  "type": "single_checkbox",
  "position": {"top": 200, "left": 300},
  "width": 48,
  "height": 48,
  "opacity": 1,
  "correctValue": true,
  "backgroundColor": "#fff",
  "borderColor": "#000000",
  "borderRadius": 2,
  "shapeType": "tick",
  "shapeTypeColor": "#22c55e"
}

STYLING GUIDELINES:
- Use modern color palettes (blues, greens, grays work well)
- Apply consistent spacing and typography
- Choose appropriate component types for the content
- Include images when they add educational value
- Use creative layouts that enhance user engagement
- Ensure good contrast and readability
  
  EXAMPLE OF A COMPLETE RESPONSE:
  \`\`\`json
  [
    {
      "backgroundColor": "#F8F9FA",
      "points": 10,
      "maxAttempts": 1,
      "components": [
        {
          "id": 1,
          "type": "text",
          "position": {"top": 20, "left": 50},
          "width": 700,
          "height": 80,
          "opacity": 1,
          "text": {
            "text": "What is the largest planet in our solar system?",
            "format": {
              "bold": true,
              "italic": false,
              "underline": false,
              "lineThrough": false,
              "align": "center",
              "size": 18,
              "color": "#1f2937",
              "font": "Arial, sans-serif"
            }
          }
        },
        {
          "id": 2,
          "type": "multiple_choice_single",
          "position": {"top": 120, "left": 200},
          "width": 400,
          "height": 250,
          "opacity": 1,
          "options": ["Earth", "Jupiter", "Mars", "Saturn"],
          "correctIndex": 1,
          "fontFamily": "Arial, sans-serif",
          "fontSize": 14,
          "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
          "optionSpacing": 8,
          "optionBackgroundColor": "#f9fafb",
          "optionBorderColor": "#d1d5db",
          "optionBorderWidth": 1,
          "optionBorderRadius": 8,
          "backgroundColor": "#ffffff",
          "selectType": "circle"
        }
      ]
    },
    {
      "backgroundColor": "#F0F9FF",
      "points": 10,
      "maxAttempts": 1,
      "components": [
        {
          "id": 1,
          "type": "text",
          "position": {"top": 20, "left": 50},
          "width": 700,
          "height": 80,
          "opacity": 1,
          "text": {
            "text": "Which planet is known as the Red Planet?",
            "format": {
              "bold": true,
              "italic": false,
              "underline": false,
              "lineThrough": false,
              "align": "center",
              "size": 18,
              "color": "#1f2937",
              "font": "Arial, sans-serif"
            }
          }
        },
        {
          "id": 2,
          "type": "true_false",
          "position": {"top": 120, "left": 300},
          "width": 200,
          "height": 60,
          "opacity": 1,
          "value": false,
          "fontFamily": "Arial, sans-serif",
          "fontSize": 14,
          "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
          "fontColor": "#000000",
          "leftBoxColor": "#22c55e",
          "rightBoxColor": "#ef4444",
          "borderRadius": 12,
          "borderColor": "#d1d5db",
          "backgroundColor": "#ffffff"
        }
      ]
    }
  ]
  \`\`\`
  
  IMPORTANT REMINDER: The JSON structure is ABSOLUTELY REQUIRED. If you do not include it, the application will not be able to add the questions to the form.` :
        "You are a quiz maker and design bot who provides insightful and concise responses. I can help you create engaging quizzes, suggest design improvements, and answer questions about quiz creation best practices.";

      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage }
          ],
          temperature: 0.7,
          max_tokens: 4000,
        }),
      });
      
      const data = await response.json();
      let responseContent = data.choices?.[0]?.message?.content || "Sorry, I didn't understand that.";
      
      if (willGenerateQuiz) {
        const jsonMatch = responseContent.match(/```json\s*([\s\S]*?)\s*```/) || 
                         responseContent.match(/```\s*([[\]{}][\s\S]*?[\]}])\s*```/) ||
                         responseContent.match(/\[\s*\{\s*"backgroundColor"[\s\S]*\}\s*\]/);
        
        if (jsonMatch) {
          let jsonString = jsonMatch[1] || jsonMatch[0];
          jsonString = jsonString.replace(/```/g, '').trim();
          
          // Try to fix incomplete JSON by adding missing closing brackets
          if (!jsonString.endsWith(']') && !jsonString.endsWith('}')) {
            // Count opening and closing brackets to see if we need to close them
            const openBrackets = (jsonString.match(/\[/g) || []).length;
            const closeBrackets = (jsonString.match(/\]/g) || []).length;
            const openBraces = (jsonString.match(/\{/g) || []).length;
            const closeBraces = (jsonString.match(/\}/g) || []).length;
            
            // Add missing closing brackets
            for (let i = 0; i < openBrackets - closeBrackets; i++) {
              jsonString += ']';
            }
            for (let i = 0; i < openBraces - closeBraces; i++) {
              jsonString += '}';
            }
          }
          
          try {
          const parsedData = JSON.parse(jsonString);
          
          let questionData = Array.isArray(parsedData) ? parsedData :
                           parsedData.questions && Array.isArray(parsedData.questions) ? parsedData.questions :
                           parsedData.components && Array.isArray(parsedData.components) ? [parsedData] :
                           null;
          
          // Validate that we have proper question data
          if (!questionData || questionData.length === 0) {
            return "I couldn't generate proper quiz questions. Please try again with more specific details about what you want to create.";
          }
          
          // Ensure each question has the required structure
          questionData = questionData.filter(question => 
            question && 
            (question.components || question.questions) && 
            Array.isArray(question.components || question.questions)
          );
          
          if (questionData.length === 0) {
            return "I couldn't generate valid quiz questions. Please try again with a clearer request.";
          }
          
          if (questionData && questionData.length > 0) {
              // Content moderation check
              const allText = JSON.stringify(questionData);
              if (!moderateContent(allText)) {
                return "I can't create content with that topic. Please try asking for an educational quiz on a different subject.";
              }
              
              // Validate and enhance the question data
              const enhancedQuestionData = questionData.map(question => {
                if (!question.components) question.components = [];
                
                // Ensure question has at least one text component for the question
                const hasTextComponent = question.components.some(comp => comp.type === 'text');
                if (!hasTextComponent) {
                  // Add a default text component if none exists
                  question.components.unshift({
                    id: 1,
                    type: 'text',
                    position: { top: 20, left: 50 },
                    width: 700,
                    height: 80,
                    opacity: 1,
                    text: {
                      text: "Question: " + (question.question || "Please answer the following question"),
                      format: {
                        bold: true,
                        italic: false,
                        underline: false,
                        lineThrough: false,
                        align: "center",
                        size: 18,
                        color: "#1f2937",
                        font: "Arial, sans-serif"
                      }
                    }
                  });
                }
                
                // Add relevant images for visual topics
                const topicKeywords = ['solar system', 'heart', 'anatomy', 'geography', 'science', 'biology', 'chemistry', 'physics', 'history', 'art', 'music'];
                const questionText = question.components.find(comp => comp.type === 'text')?.text?.text || '';
                const hasImage = question.components.some(comp => comp.type === 'image_upload');
                
                if (!hasImage && topicKeywords.some(keyword => questionText.toLowerCase().includes(keyword))) {
                  // Add relevant image based on topic
                  let imagePrompt = '';
                  if (questionText.toLowerCase().includes('solar system') || questionText.toLowerCase().includes('planet')) {
                    imagePrompt = 'a beautiful diagram of the solar system showing all planets in order with labels';
                  } else if (questionText.toLowerCase().includes('heart') || questionText.toLowerCase().includes('anatomy')) {
                    imagePrompt = 'a detailed anatomical diagram of the human heart with labels';
                  } else if (questionText.toLowerCase().includes('geography') || questionText.toLowerCase().includes('country')) {
                    imagePrompt = 'a world map showing countries and continents';
                  } else if (questionText.toLowerCase().includes('biology') || questionText.toLowerCase().includes('cell')) {
                    imagePrompt = 'a detailed diagram of a biological cell with organelles labeled';
                  } else if (questionText.toLowerCase().includes('chemistry') || questionText.toLowerCase().includes('molecule')) {
                    imagePrompt = 'a molecular structure diagram with atoms and bonds';
                  } else if (questionText.toLowerCase().includes('physics') || questionText.toLowerCase().includes('force')) {
                    imagePrompt = 'a physics diagram showing forces and motion';
                  } else if (questionText.toLowerCase().includes('history') || questionText.toLowerCase().includes('ancient')) {
                    imagePrompt = 'a historical illustration relevant to the topic';
                  } else if (questionText.toLowerCase().includes('art') || questionText.toLowerCase().includes('painting')) {
                    imagePrompt = 'a famous artwork or artistic style example';
                  } else if (questionText.toLowerCase().includes('music') || questionText.toLowerCase().includes('instrument')) {
                    imagePrompt = 'musical instruments or musical notation';
                  }
                  
                  if (imagePrompt) {
                    question.components.push({
                      id: question.components.length + 1,
                      type: 'image_upload',
                      position: { top: 100, left: 550 },
                      width: 200,
                      height: 200,
                      opacity: 1,
                      prompt: imagePrompt
                    });
                  }
                }
                
                // Ensure each component has required fields with better positioning
                question.components = question.components.map((comp, index) => {
                  // Calculate better positioning based on component type and order
                  let position = comp.position || { top: 50, left: 50 };
                  let width = comp.width || 200;
                  let height = comp.height || 100;
                  
                  // Smart positioning based on component type and order
                  if (comp.type === 'text') {
                    position = comp.position || { top: 20, left: 50 };
                    width = comp.width || 700;
                    height = comp.height || 80;
                  } else if (comp.type === 'multiple_choice_single' || comp.type === 'multiple_choice_multi') {
                    position = comp.position || { top: 120, left: 200 };
                    width = comp.width || 400;
                    height = comp.height || 250;
                  } else if (comp.type === 'true_false') {
                    position = comp.position || { top: 120, left: 300 };
                    width = comp.width || 200;
                    height = comp.height || 60;
                  } else if (comp.type === 'ranking') {
                    position = comp.position || { top: 120, left: 150 };
                    width = comp.width || 500;
                    height = comp.height || 300;
                  } else if (comp.type === 'short_text_answer') {
                    position = comp.position || { top: 120, left: 250 };
                    width = comp.width || 300;
                    height = comp.height || 50;
                  } else if (comp.type === 'numeric_slider' || comp.type === 'discrete_slider') {
                    position = comp.position || { top: 120, left: 200 };
                    width = comp.width || 400;
                    height = comp.height || 120;
                  } else if (comp.type === 'matching_pairs') {
                    position = comp.position || { top: 120, left: 100 };
                    width = comp.width || 600;
                    height = comp.height || 350;
                  } else if (comp.type === 'image_upload') {
                    position = comp.position || { top: 100, left: 550 };
                    width = comp.width || 200;
                    height = comp.height || 200;
                  } else if (comp.type === 'toggle_button' || comp.type === 'single_checkbox') {
                    position = comp.position || { top: 120, left: 300 };
                    width = comp.width || 100;
                    height = comp.height || 50;
                  }
                  
                  // Better positioning logic for multiple components
                  if (index > 0) {
                    // Find the previous component to position relative to it
                    const prevComponent = question.components[index - 1];
                    if (prevComponent) {
                      // Position below the previous component with proper spacing
                      position.top = prevComponent.position.top + prevComponent.height + 20;
                      
                      // Center align components for better visual structure
                      if (comp.type === 'multiple_choice_single' || comp.type === 'multiple_choice_multi') {
                        position.left = 200;
                      } else if (comp.type === 'true_false') {
                        position.left = 300;
                      } else if (comp.type === 'short_text_answer') {
                        position.left = 250;
                      }
                    }
                  }
                  
                  const enhancedComp = {
                    id: comp.id || index + 1,
                    type: comp.type,
                    position: position,
                    width: width,
                    height: height,
                    opacity: comp.opacity !== undefined ? comp.opacity : 1,
                    ...comp
                  };
                  
                  // Add default styling for different component types
                  if (enhancedComp.type === 'multiple_choice_single' || enhancedComp.type === 'multiple_choice_multi') {
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.optionSpacing = enhancedComp.optionSpacing || 8;
                    enhancedComp.optionBackgroundColor = enhancedComp.optionBackgroundColor || "#f9fafb";
                    enhancedComp.optionBorderColor = enhancedComp.optionBorderColor || "#d1d5db";
                    enhancedComp.optionBorderWidth = enhancedComp.optionBorderWidth || 1;
                    enhancedComp.optionBorderRadius = enhancedComp.optionBorderRadius || 8;
                    enhancedComp.backgroundColor = enhancedComp.backgroundColor || "#ffffff";
                    enhancedComp.selectType = enhancedComp.selectType || (enhancedComp.type === 'multiple_choice_single' ? 'circle' : 'square');
                  }
                  
                  if (enhancedComp.type === 'true_false') {
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.fontColor = enhancedComp.fontColor || "#000000";
                    enhancedComp.leftBoxColor = enhancedComp.leftBoxColor || "#22c55e";
                    enhancedComp.rightBoxColor = enhancedComp.rightBoxColor || "#ef4444";
                    enhancedComp.borderRadius = enhancedComp.borderRadius || 12;
                    enhancedComp.borderColor = enhancedComp.borderColor || "#d1d5db";
                    enhancedComp.backgroundColor = enhancedComp.backgroundColor || "#ffffff";
                  }
                  
                  if (enhancedComp.type === 'ranking') {
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.optionSpacing = enhancedComp.optionSpacing || 8;
                    enhancedComp.optionBackgroundColor = enhancedComp.optionBackgroundColor || "#f9fafb";
                    enhancedComp.optionBorderColor = enhancedComp.optionBorderColor || "#d1d5db";
                    enhancedComp.optionBorderWidth = enhancedComp.optionBorderWidth || 1;
                    enhancedComp.optionBorderRadius = enhancedComp.optionBorderRadius || 8;
                    enhancedComp.backgroundColor = enhancedComp.backgroundColor || "#ffffff";
                    enhancedComp.showNumber = enhancedComp.showNumber !== undefined ? enhancedComp.showNumber : true;
                  }
                  
                  if (enhancedComp.type === 'short_text_answer') {
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 16;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.fontColor = enhancedComp.fontColor || "#000000";
                    enhancedComp.textAlign = enhancedComp.textAlign || "left";
                    enhancedComp.lineSpacing = enhancedComp.lineSpacing || 1.2;
                    enhancedComp.letterSpacing = enhancedComp.letterSpacing || 0;
                    enhancedComp.listStyle = enhancedComp.listStyle || "none";
                    enhancedComp.correctAnswer = enhancedComp.correctAnswer || "";
                  }
                  
                  if (enhancedComp.type === 'numeric_slider') {
                    enhancedComp.minValue = enhancedComp.minValue || 0;
                    enhancedComp.maxValue = enhancedComp.maxValue || 100;
                    enhancedComp.targetValue = enhancedComp.targetValue || 50;
                    enhancedComp.currentValue = enhancedComp.currentValue || 50;
                    enhancedComp.sliderColor = enhancedComp.sliderColor || "#3b82f6";
                    enhancedComp.sliderBackgroundColor = enhancedComp.sliderBackgroundColor || "#e5e7eb";
                    enhancedComp.optionBackgroundColor = enhancedComp.optionBackgroundColor || "#ffffff";
                    enhancedComp.showCurrentValue = enhancedComp.showCurrentValue !== undefined ? enhancedComp.showCurrentValue : true;
                    enhancedComp.optionBorderRadius = enhancedComp.optionBorderRadius || 8;
                    enhancedComp.optionSpacing = enhancedComp.optionSpacing || 4;
                    enhancedComp.thickness = enhancedComp.thickness || 8;
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                  }
                  
                  if (enhancedComp.type === 'discrete_slider') {
                    enhancedComp.optionSpacing = enhancedComp.optionSpacing || 8;
                    enhancedComp.optionTextColor = enhancedComp.optionTextColor || "#000000";
                    enhancedComp.optionSliderColor = enhancedComp.optionSliderColor || "#3b82f6";
                    enhancedComp.optionSliderBackgroundColor = enhancedComp.optionSliderBackgroundColor || "#e5e7eb";
                    enhancedComp.thickness = enhancedComp.thickness || 6;
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.optionBackgroundColor = enhancedComp.optionBackgroundColor || "#f9fafb";
                    enhancedComp.optionBorderColor = enhancedComp.optionBorderColor || "#d1d5db";
                    enhancedComp.optionBorderRadius = enhancedComp.optionBorderRadius || 8;
                    enhancedComp.selectedIndex = enhancedComp.selectedIndex || 0;
                  }
                  
                  if (enhancedComp.type === 'matching_pairs') {
                    enhancedComp.optionTextColor = enhancedComp.optionTextColor || "#000000";
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.optionBackgroundColor = enhancedComp.optionBackgroundColor || "#f9fafb";
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.optionBorderColor = enhancedComp.optionBorderColor || "#4b5563";
                    enhancedComp.optionBorderWidth = enhancedComp.optionBorderWidth || 1;
                    enhancedComp.optionBorderStyle = enhancedComp.optionBorderStyle || "solid";
                    enhancedComp.optionBorderRadius = enhancedComp.optionBorderRadius || "0.375rem";
                    enhancedComp.pairs = enhancedComp.pairs || [];
                  }
                  
                  if (enhancedComp.type === 'toggle_button') {
                    enhancedComp.toggled = enhancedComp.toggled || false;
                    enhancedComp.borderRadius = enhancedComp.borderRadius || 8;
                    enhancedComp.borderWidth = enhancedComp.borderWidth || 2;
                    enhancedComp.backgroundColor = enhancedComp.backgroundColor || "#ffffff";
                    enhancedComp.borderColor = enhancedComp.borderColor || "#000000";
                    enhancedComp.corners = enhancedComp.corners || 4;
                  }
                  
                  if (enhancedComp.type === 'single_checkbox') {
                    enhancedComp.correctValue = enhancedComp.correctValue || true;
                    enhancedComp.backgroundColor = enhancedComp.backgroundColor || "#fff";
                    enhancedComp.borderColor = enhancedComp.borderColor || "#000000";
                    enhancedComp.borderRadius = enhancedComp.borderRadius || 2;
                    enhancedComp.shapeType = enhancedComp.shapeType || "tick";
                    enhancedComp.shapeTypeColor = enhancedComp.shapeTypeColor || "#22c55e";
                  }
                  
                  if (enhancedComp.type === 'text') {
                    enhancedComp.text = enhancedComp.text || { text: "Text content", format: {} };
                    enhancedComp.text.format = {
                      bold: false,
                      italic: false,
                      underline: false,
                      lineThrough: false,
                      align: "center",
                      size: 16,
                      color: "#000000",
                      font: "Arial, sans-serif",
                      ...enhancedComp.text.format
                    };
                  }
                  
                  return enhancedComp;
                });
                
                // Reorganize components to ensure proper structure
                const reorganizedComponents = [];
                
                // First, add all text components (questions)
                const textComponents = question.components.filter(comp => comp.type === 'text');
                reorganizedComponents.push(...textComponents);
                
                // Then, add all answer components (excluding text)
                const answerComponents = question.components.filter(comp => comp.type !== 'text');
                reorganizedComponents.push(...answerComponents);
                
                // Reassign IDs and positions for proper order
                reorganizedComponents.forEach((comp, index) => {
                  comp.id = index + 1;
                  
                  // Ensure proper positioning
                  if (comp.type === 'text') {
                    comp.position = { top: 20, left: 50 };
                    comp.width = 700;
                    comp.height = 80;
                  } else {
                    // Position answer components below text
                    const textHeight = textComponents.length > 0 ? 80 : 0;
                    comp.position = { 
                      top: 20 + textHeight + 20 + (index - textComponents.length) * 20, 
                      left: comp.position.left 
                    };
                  }
                });
                
                return {
                  backgroundColor: question.backgroundColor || "#F8F9FA",
                  points: question.points || 10,
                  maxAttempts: question.maxAttempts || 1,
                  components: reorganizedComponents
                };
              });
              
              const addedCount = await appendQuestionsToForm(enhancedQuestionData);
            const humanReadableResponse = responseContent.replace(/```json[\s\S]*?```/g, '').trim();
              
              // Update conversation context based on the generated quiz
              const newContext = { ...conversationContext };
              if (enhancedQuestionData.length > 0) {
                const firstQuestion = enhancedQuestionData[0];
                const componentTypes = firstQuestion.components.map(comp => comp.type);
                newContext.questionTypes = [...new Set([...conversationContext.questionTypes, ...componentTypes])];
                
                // Extract topic from the question text if available
                const questionText = firstQuestion.components.find(comp => comp.type === 'text')?.text?.text || '';
                if (questionText && !conversationContext.currentTopic) {
                  // Simple topic extraction - could be enhanced
                  const topicKeywords = ['science', 'math', 'history', 'geography', 'literature', 'biology', 'chemistry', 'physics', 'art', 'music'];
                  const foundTopic = topicKeywords.find(keyword => questionText.toLowerCase().includes(keyword));
                  if (foundTopic) {
                    newContext.currentTopic = foundTopic;
                  }
                }
              }
              setConversationContext(newContext);
              
            return `${humanReadableResponse}\n\nI've added ${addedCount} new question${addedCount !== 1 ? 's' : ''} to your form.`;
            }
          } catch (parseError) {
            console.error("JSON parsing error:", parseError);
            return `${responseContent}\n\nI encountered an error parsing the quiz data. The response may have been cut off due to length. Please try asking for fewer questions or a more specific request.`;
          }
        }
        
        const secondResponse = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${OPENAI_API_KEY}`,
          },
          body: JSON.stringify({
            model: model,
            messages: [
              { role: "system", content: `You are a quiz generator that responds ONLY with a JSON array of questions. Format with \`\`\`json and \`\`\` wrapping the content. 

Create 3-5 well-structured, educational questions with the following requirements:
- Each question must have a "backgroundColor", "points", "maxAttempts", and "components" array
- Include a mix of question types (multiple choice, true/false, ranking, etc.)
- Use proper positioning and sizing for 800x600 canvas
- Make questions educational and engaging
- Include correct answers where applicable

IMPORTANT: Each question in the JSON array will be created as a SEPARATE question tab in the form. Do NOT combine multiple questions into a single question object. Each question should be its own individual object in the array.

CRITICAL STRUCTURE REQUIREMENTS:
- Each question MUST have a clear text component with the question text at the top
- Position text components at (top: 20, left: 50) with width: 700, height: 80
- Position answer components below the question text (top: 120+)
- Use consistent left alignment for answer components (left: 200-300)
- Ensure proper vertical spacing between components (20px gaps)
- Do NOT mix different question types in the same question
- Each question should focus on ONE specific question type

IMAGE GENERATION REQUIREMENTS:
- ALWAYS include relevant images for visual topics (science, anatomy, geography, etc.)
- Use image_upload components with appropriate prompts
- Position images on the right side (left: 550, top: 100)
- Size images appropriately (200x200px)
- Generate educational diagrams, charts, and illustrations
- Include labels and annotations in image prompts

Example structure:
\`\`\`json
[
  {
    "backgroundColor": "#F8F9FA",
    "points": 10,
    "maxAttempts": 1,
    "components": [
      {
        "id": 1,
        "type": "text",
        "position": {"top": 20, "left": 50},
        "width": 700,
        "height": 80,
        "opacity": 1,
        "text": {
          "text": "What is the capital of France?",
          "format": {
            "bold": true,
            "italic": false,
            "underline": false,
            "lineThrough": false,
            "align": "center",
            "size": 18,
            "color": "#1f2937",
            "font": "Arial, sans-serif"
          }
        }
      },
      {
        "id": 2,
        "type": "multiple_choice_single",
        "position": {"top": 120, "left": 200},
        "width": 400,
        "height": 250,
        "opacity": 1,
        "options": ["London", "Paris", "Berlin", "Madrid"],
        "correctIndex": 1,
        "fontFamily": "Arial, sans-serif",
        "fontSize": 14,
        "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
        "optionSpacing": 8,
        "optionBackgroundColor": "#f9fafb",
        "optionBorderColor": "#d1d5db",
        "optionBorderWidth": 1,
        "optionBorderRadius": 8,
        "backgroundColor": "#ffffff",
        "selectType": "circle"
      }
    ]
  },
  {
    "backgroundColor": "#F0F9FF",
    "points": 10,
    "maxAttempts": 1,
    "components": [
      {
        "id": 1,
        "type": "text",
        "position": {"top": 20, "left": 50},
        "width": 700,
        "height": 80,
        "opacity": 1,
        "text": {
          "text": "Which country is known for the Eiffel Tower?",
          "format": {
            "bold": true,
            "italic": false,
            "underline": false,
            "lineThrough": false,
            "align": "center",
            "size": 18,
            "color": "#1f2937",
            "font": "Arial, sans-serif"
          }
        }
      },
      {
        "id": 2,
        "type": "true_false",
        "position": {"top": 120, "left": 300},
        "width": 200,
        "height": 60,
        "opacity": 1,
        "value": true,
        "fontFamily": "Arial, sans-serif",
        "fontSize": 14,
        "fontStyles": {"bold": false, "italic": false, "underline": false, "lineThrough": false},
        "fontColor": "#000000",
        "leftBoxColor": "#22c55e",
        "rightBoxColor": "#ef4444",
        "borderRadius": 12,
        "borderColor": "#d1d5db",
        "backgroundColor": "#ffffff"
      }
    ]
  }
]
\`\`\`` },
              { role: "user", content: `Based on this request: "${userMessage}", generate ONLY a JSON array of quiz questions to add to a form.` }
            ],
            temperature: 0.7,
            max_tokens: 6000,
          }),
        });
        
        const secondData = await secondResponse.json();
        const secondResponseContent = secondData.choices?.[0]?.message?.content || "";
        const secondJsonMatch = secondResponseContent.match(/```json\s*([\s\S]*?)\s*```/) || 
                              secondResponseContent.match(/```\s*([[\]{}][\s\S]*?[\]}])\s*```/) ||
                              secondResponseContent.match(/\[\s*\{\s*"backgroundColor"[\s\S]*\}\s*\]/);
        
        if (secondJsonMatch) {
          let jsonString = secondJsonMatch[1] || secondJsonMatch[0];
          jsonString = jsonString.replace(/```/g, '').trim();
          
          // Try to fix incomplete JSON by adding missing closing brackets
          if (!jsonString.endsWith(']') && !jsonString.endsWith('}')) {
            // Count opening and closing brackets to see if we need to close them
            const openBrackets = (jsonString.match(/\[/g) || []).length;
            const closeBrackets = (jsonString.match(/\]/g) || []).length;
            const openBraces = (jsonString.match(/\{/g) || []).length;
            const closeBraces = (jsonString.match(/\}/g) || []).length;
            
            // Add missing closing brackets
            for (let i = 0; i < openBrackets - closeBrackets; i++) {
              jsonString += ']';
            }
            for (let i = 0; i < openBraces - closeBraces; i++) {
              jsonString += '}';
            }
          }
          
          try {
          const questionData = JSON.parse(jsonString);
          
          if (Array.isArray(questionData) && questionData.length > 0) {
              // Content moderation check
              const allText = JSON.stringify(questionData);
              if (!moderateContent(allText)) {
                return "I can't create content with that topic. Please try asking for an educational quiz on a different subject.";
              }
              
              // Apply the same enhancement logic as the first response
              const enhancedQuestionData = questionData.map(question => {
                if (!question.components) question.components = [];
                
                // Ensure question has at least one text component for the question
                const hasTextComponent = question.components.some(comp => comp.type === 'text');
                if (!hasTextComponent) {
                  // Add a default text component if none exists
                  question.components.unshift({
                    id: 1,
                    type: 'text',
                    position: { top: 20, left: 50 },
                    width: 700,
                    height: 80,
                    opacity: 1,
                    text: {
                      text: "Question: " + (question.question || "Please answer the following question"),
                      format: {
                        bold: true,
                        italic: false,
                        underline: false,
                        lineThrough: false,
                        align: "center",
                        size: 18,
                        color: "#1f2937",
                        font: "Arial, sans-serif"
                      }
                    }
                  });
                }
                
                // Add relevant images for visual topics
                const topicKeywords = ['solar system', 'heart', 'anatomy', 'geography', 'science', 'biology', 'chemistry', 'physics', 'history', 'art', 'music'];
                const questionText = question.components.find(comp => comp.type === 'text')?.text?.text || '';
                const hasImage = question.components.some(comp => comp.type === 'image_upload');
                
                if (!hasImage && topicKeywords.some(keyword => questionText.toLowerCase().includes(keyword))) {
                  // Add relevant image based on topic
                  let imagePrompt = '';
                  if (questionText.toLowerCase().includes('solar system') || questionText.toLowerCase().includes('planet')) {
                    imagePrompt = 'a beautiful diagram of the solar system showing all planets in order with labels';
                  } else if (questionText.toLowerCase().includes('heart') || questionText.toLowerCase().includes('anatomy')) {
                    imagePrompt = 'a detailed anatomical diagram of the human heart with labels';
                  } else if (questionText.toLowerCase().includes('geography') || questionText.toLowerCase().includes('country')) {
                    imagePrompt = 'a world map showing countries and continents';
                  } else if (questionText.toLowerCase().includes('biology') || questionText.toLowerCase().includes('cell')) {
                    imagePrompt = 'a detailed diagram of a biological cell with organelles labeled';
                  } else if (questionText.toLowerCase().includes('chemistry') || questionText.toLowerCase().includes('molecule')) {
                    imagePrompt = 'a molecular structure diagram with atoms and bonds';
                  } else if (questionText.toLowerCase().includes('physics') || questionText.toLowerCase().includes('force')) {
                    imagePrompt = 'a physics diagram showing forces and motion';
                  } else if (questionText.toLowerCase().includes('history') || questionText.toLowerCase().includes('ancient')) {
                    imagePrompt = 'a historical illustration relevant to the topic';
                  } else if (questionText.toLowerCase().includes('art') || questionText.toLowerCase().includes('painting')) {
                    imagePrompt = 'a famous artwork or artistic style example';
                  } else if (questionText.toLowerCase().includes('music') || questionText.toLowerCase().includes('instrument')) {
                    imagePrompt = 'musical instruments or musical notation';
                  }
                  
                  if (imagePrompt) {
                    question.components.push({
                      id: question.components.length + 1,
                      type: 'image_upload',
                      position: { top: 100, left: 550 },
                      width: 200,
                      height: 200,
                      opacity: 1,
                      prompt: imagePrompt
                    });
                  }
                }
                
                question.components = question.components.map((comp, index) => {
                  const enhancedComp = {
                    id: comp.id || index + 1,
                    type: comp.type,
                    position: comp.position || { top: 100 + index * 50, left: 100 + index * 20 },
                    width: comp.width || 200,
                    height: comp.height || 100,
                    opacity: comp.opacity !== undefined ? comp.opacity : 1,
                    ...comp
                  };
                  
                  // Apply default styling based on component type (same logic as above)
                  if (enhancedComp.type === 'multiple_choice_single' || enhancedComp.type === 'multiple_choice_multi') {
                    enhancedComp.fontFamily = enhancedComp.fontFamily || "Arial, sans-serif";
                    enhancedComp.fontSize = enhancedComp.fontSize || 14;
                    enhancedComp.fontStyles = enhancedComp.fontStyles || { bold: false, italic: false, underline: false, lineThrough: false };
                    enhancedComp.optionSpacing = enhancedComp.optionSpacing || 8;
                    enhancedComp.optionBackgroundColor = enhancedComp.optionBackgroundColor || "#f9fafb";
                    enhancedComp.optionBorderColor = enhancedComp.optionBorderColor || "#d1d5db";
                    enhancedComp.optionBorderWidth = enhancedComp.optionBorderWidth || 1;
                    enhancedComp.optionBorderRadius = enhancedComp.optionBorderRadius || 8;
                    enhancedComp.backgroundColor = enhancedComp.backgroundColor || "#ffffff";
                    enhancedComp.selectType = enhancedComp.selectType || (enhancedComp.type === 'multiple_choice_single' ? 'circle' : 'square');
                  }
                  
                  // Add other component type enhancements as needed...
                  
                  return enhancedComp;
                });
                
                // Reorganize components to ensure proper structure
                const reorganizedComponents = [];
                
                // First, add all text components (questions)
                const textComponents = question.components.filter(comp => comp.type === 'text');
                reorganizedComponents.push(...textComponents);
                
                // Then, add all answer components (excluding text)
                const answerComponents = question.components.filter(comp => comp.type !== 'text');
                reorganizedComponents.push(...answerComponents);
                
                // Reassign IDs and positions for proper order
                reorganizedComponents.forEach((comp, index) => {
                  comp.id = index + 1;
                  
                  // Ensure proper positioning
                  if (comp.type === 'text') {
                    comp.position = { top: 20, left: 50 };
                    comp.width = 700;
                    comp.height = 80;
                  } else {
                    // Position answer components below text
                    const textHeight = textComponents.length > 0 ? 80 : 0;
                    comp.position = { 
                      top: 20 + textHeight + 20 + (index - textComponents.length) * 20, 
                      left: comp.position.left 
                    };
                  }
                });
                
                return {
                  backgroundColor: question.backgroundColor || "#F8F9FA",
                  points: question.points || 10,
                  maxAttempts: question.maxAttempts || 1,
                  components: reorganizedComponents
                };
              });
              
              const addedCount = await appendQuestionsToForm(enhancedQuestionData);
            return `${responseContent}\n\nI've added ${addedCount} new question${addedCount !== 1 ? 's' : ''} to your form.`;
            }
          } catch (parseError) {
            console.error("Second response JSON parsing error:", parseError);
            return `${responseContent}\n\nI encountered an error parsing the quiz data. The response may have been cut off due to length. Please try asking for fewer questions or a more specific request.`;
          }
        }
        
        return `${responseContent}\n\nI couldn't generate the proper structure. Please try again with more specific details.`;
      }
      
      // Update user quota after successful response
      await updateUserQuota();
      
      return responseContent;
    } catch (error) {
      console.error("Error fetching OpenAI API:", error);
      
      // Log error for monitoring
      if (error.response) {
        console.error("API Error Response:", error.response.status, error.response.data);
      }
      
      // Return user-friendly error message
      if (error.message.includes('rate limit')) {
        return "I'm experiencing high demand right now. Please try again in a few moments.";
      } else if (error.message.includes('network') || error.message.includes('fetch')) {
        return "I'm having trouble connecting right now. Please check your internet connection and try again.";
      } else {
        return "I encountered an unexpected error. Please try again with a different request.";
      }
    }
  };

  const handleUserSubmit = async (e) => {
    e.preventDefault();
    if (inputValue.trim() === "") return;

    try {
      await addDoc(collection(db, "chatbot"), {
        sender: "user",
        message: inputValue,
        createdAt: serverTimestamp(),
        formId: formId
      });

      const userMessage = inputValue;
      setInputValue("");
      setLoading(true);

      const chatbotResponse = await getChatbotResponse(userMessage);
      await addDoc(collection(db, "chatbot"), {
        sender: "chatbot",
        message: chatbotResponse,
        createdAt: serverTimestamp(),
        formId: formId
      });
    } catch (error) {
      console.error("Error sending message:", error);
    } finally {
      setLoading(false);
      setGeneratingQuiz(false);
    }
  };

  // Show loading state while checking authentication
  if (loadingAuth) {
    return (
      <div className="w-full h-full bg-white rounded-lg shadow-lg overflow-hidden flex flex-col">
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <Loader className="animate-spin mx-auto mb-4 text-blue-600" size={40} />
            <p className="text-gray-600">Loading AI Assistant...</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-white rounded-lg shadow-lg overflow-hidden flex flex-col">
      <div className="bg-gradient-to-r from-blue-600 to-blue-700 p-4 flex justify-between items-center">
        <div className="flex items-center space-x-2">
          <Sparkles className="text-white" size={24} />
          <h1 className="text-xl font-semibold text-white">Quiz Designer AI</h1>
        </div>
        <div className="flex items-center space-x-2">
          <button
            onClick={clearChat}
            disabled={loading || generatingQuiz}
            className="p-2 text-white hover:text-red-200 transition-colors"
            title="Clear chat history"
          >
            <Trash2 size={20} />
          </button>
          <button
            onClick={onClose}
            className="text-white hover:text-gray-200 transition-colors text-xl font-bold"
          >
            ×
          </button>
        </div>
      </div>
      
      {/* Quota Display */}
      {user && (
        <div className="px-4 py-2 bg-gray-50 border-b">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="flex items-center space-x-1">
                <Bot size={16} className="text-blue-600" />
                <span className="text-sm font-medium text-gray-700">
                  AI Requests: {userQuota.used}/{userQuota.limit}
                </span>
              </div>
              {quotaExceeded && (
                <div className="flex items-center space-x-1 text-red-600">
                  <AlertCircle size={16} />
                  <span className="text-sm font-medium">Quota Exceeded</span>
                </div>
              )}
            </div>
            <div className="flex items-center space-x-2">
              {!userQuota.isPremium && (
                <button className="flex items-center space-x-1 px-3 py-1 bg-gradient-to-r from-yellow-400 to-yellow-500 text-white text-xs font-medium rounded-full hover:from-yellow-500 hover:to-yellow-600 transition-all">
                  <Crown size={14} />
                  <span>Upgrade</span>
                </button>
              )}
              {/* Reset button for testing - remove in production */}
              <button 
                onClick={resetQuota}
                className="px-2 py-1 bg-red-500 text-white text-xs rounded hover:bg-red-600 transition-colors"
                title="Reset quota (testing only)"
              >
                Reset
              </button>
            </div>
          </div>
          {quotaExceeded && (
            <div className="mt-2 p-2 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-sm text-red-700">
                Your free quota is finished! You've used all 2 free AI requests. 
                <span className="font-medium"> Please upgrade to Premium for unlimited access.</span>
              </p>
            </div>
          )}
        </div>
      )}
      
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 && (
          <div className="text-center p-6 text-gray-500">
            <Bot size={40} className="mx-auto mb-3 text-blue-500 opacity-70" />
            <h3 className="font-semibold text-gray-700 mb-1">Quiz Designer AI</h3>
            <p className="text-sm mb-4">Hello! I can help you create engaging, visually appealing quizzes with modern designs. I support all question types and can automatically add relevant images.</p>
            <div className="grid grid-cols-1 gap-2 max-w-md mx-auto text-sm">
              <button 
                onClick={() => setInputValue("Create a comprehensive science quiz about the solar system with 5 multiple choice questions, true/false questions, and include relevant images")}
                className="p-3 text-left rounded-lg border border-gray-200 hover:bg-blue-50 hover:border-blue-300 transition-colors"
              >
                🌌 Solar System Science Quiz (5 questions + images)
              </button>
              <button 
                onClick={() => setInputValue("Make a personality assessment with 4 ranking questions, discrete sliders, and multiple choice questions")}
                className="p-3 text-left rounded-lg border border-gray-200 hover:bg-green-50 hover:border-green-300 transition-colors"
              >
                🧠 Personality Assessment (4 questions + sliders)
              </button>
              <button 
                onClick={() => setInputValue("Create a geography quiz with 3 matching pairs questions, 2 true/false questions, and short text answers")}
                className="p-3 text-left rounded-lg border border-gray-200 hover:bg-purple-50 hover:border-purple-300 transition-colors"
              >
                🗺️ World Geography Quiz (5 questions + matching)
              </button>
              <button 
                onClick={() => setInputValue("Build a customer satisfaction survey with 4 rating scale questions, 2 text input questions, and 1 ranking question")}
                className="p-3 text-left rounded-lg border border-gray-200 hover:bg-orange-50 hover:border-orange-300 transition-colors"
              >
                📊 Customer Satisfaction Survey (7 questions)
              </button>
              <button 
                onClick={() => setInputValue("Create a medical quiz about the heart with 4 multiple choice questions, 1 true/false question, and include anatomical images")}
                className="p-3 text-left rounded-lg border border-gray-200 hover:bg-red-50 hover:border-red-300 transition-colors"
              >
                ❤️ Heart Anatomy Quiz (5 questions + images)
              </button>
            </div>
            <div className="mt-4 text-xs text-gray-400">
              💡 Tip: I can create quizzes with any topic, difficulty level, or question type! For complex quizzes, try asking for 3-4 questions at a time.
            </div>
          </div>
        )}
        
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex items-start space-x-2 ${
              msg.sender === "user" ? "flex-row-reverse space-x-reverse" : ""
            }`}
          >
            <div className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${
              msg.sender === "user" ? "bg-blue-100" : "bg-emerald-100"
            }`}>
              {msg.sender === "user" ? (
                <User size={20} className="text-blue-600" />
              ) : (
                <Bot size={20} className="text-emerald-600" />
              )}
            </div>
            <div
              className={`max-w-[75%] rounded-2xl px-4 py-2 ${
                msg.sender === "user"
                  ? "bg-blue-600 text-white"
                  : "bg-gray-100 text-gray-800"
              }`}
            >
              {msg.sender === "chatbot" ? (
                <TypewriterText text={msg.message} isNew={msg.isNew} />
              ) : (
                msg.message
              )}
            </div>
          </div>
        ))}
        
        {generatingQuiz && (
          <div className="flex items-start space-x-2 mb-4">
            <div className="flex-shrink-0 w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center">
              <Bot size={20} className="text-emerald-600" />
            </div>
            <div className="bg-gray-100 rounded-2xl px-4 py-3 max-w-[75%]">
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <Loader size={18} className="text-blue-500 animate-spin" />
                    <div className="absolute inset-0 animate-ping opacity-30 rounded-full bg-blue-400" 
                        style={{animationDuration: "3s"}}></div>
                  </div>
                  <div className="text-gray-700">
                    <p className="font-medium">Creating content...</p>
                    <p className="text-xs text-gray-500 mt-1">
                      Designing components for your form
                    </p>
                  </div>
                </div>
                <div className="space-y-2 pt-1">
                  <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden">
                    <div className="h-full bg-gradient-to-r from-blue-400 to-purple-500 w-0 animate-progress-bar" 
                        style={{
                          animationDuration: "15s",
                          animationTimingFunction: "cubic-bezier(0.1, 0.5, 0.5, 1)"
                        }}></div>
                  </div>
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>Processing</span>
                    <span>Creating</span>
                    <span>Adding</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {loading && !generatingQuiz && (
          <div className="flex items-start space-x-2">
            <div className="flex-shrink-0 w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center">
              <Bot size={20} className="text-emerald-600" />
            </div>
            <div className="bg-gray-100 rounded-2xl px-4 py-2">
              <div className="flex space-x-1">
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" />
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce delay-100" />
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce delay-200" />
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <form onSubmit={handleUserSubmit} className="border-t border-gray-100 p-4">
        <div className="flex space-x-2">
          <input
            type="text"
            className="flex-1 px-4 py-2 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            placeholder={conversationContext.currentTopic ? 
              `Continue with ${conversationContext.currentTopic} quiz or ask for something new...` : 
              "Create a quiz, add questions, or ask for design help..."
            }
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            disabled={loading || generatingQuiz}
          />
          <button
            type="submit"
            disabled={loading || generatingQuiz}
            className="px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors duration-200 flex items-center space-x-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Send size={18} />
          </button>
        </div>
      </form>
    </div>
  );
};

export default ChatBox;